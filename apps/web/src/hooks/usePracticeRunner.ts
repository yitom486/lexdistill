import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { usesLocalReview } from '../platform/local-review.js';
import { useSubmitObjectiveMutation, useSubmitSubjectiveMutation, useFinalizePracticeRunMutation } from '../queries/practice-plan.js';
import type { PracticeItemAttempt, GeneratedQuestion } from '@lexdistill/protocol';

export interface PracticeRunnerItem {
  itemId: string;
  blockId: string;
  question: GeneratedQuestion;
  gradingMode: 'AUTO_IMMEDIATE' | 'AI_IMMEDIATE' | 'AI_BATCH';
}

export type ItemStatus = PracticeItemAttempt['status'];
export interface ItemViewState {
  status: ItemStatus;
  userAnswer: string;
  grading?: Record<string, unknown> | undefined;
  isCorrect?: boolean | undefined;
  /** 正在提交中（本地交互态，不代表已批改） */
  submitting?: boolean | undefined;
}

export const isObjectiveQuestion = (q: GeneratedQuestion) =>
  q.type === 'MULTIPLE_CHOICE' || q.type === 'FILL_IN_BLANK' || q.type === 'SENTENCE_REORDER';

export function isAutomatic(item: PracticeRunnerItem) {
  return isObjectiveQuestion(item.question) ||
    (item.question.type === 'LISTENING_DICTATION' && item.gradingMode === 'AUTO_IMMEDIATE');
}

function persistedState(a: PracticeItemAttempt): ItemViewState {
  return {
    status: a.status,
    userAnswer: a.userAnswer ?? '',
    grading: a.gradingResult,
    isCorrect: (a.gradingResult as { isCorrect?: boolean } | undefined)?.isCorrect,
  };
}

/**
 * usePracticeRunner — ViewModel 层。
 * 事实源唯一：已持久化结果以 Query attempts 为准；本地仅保留草稿与
 * 提交中的交互态（pending），成功后以服务端返回/invalidate 为准，
 * 失败回滚 pending 并保留草稿。由后端根据冻结题目判分。
 */
export function usePracticeRunner(opts: {
  userId: string;
  runId: string;
  items: PracticeRunnerItem[];
  attempts: PracticeItemAttempt[];
  language: 'en' | 'ja' | 'ko';
  placement?: boolean | undefined;
}) {
  const { userId, runId, items, attempts, language } = opts;
  const localRules = !opts.placement && usesLocalReview(userId);
  const localCompletion = localRules && !attempts.some(a => a.status === 'GRADED' &&
    (a.gradingResult?.['source'] === 'ai' || a.gradingResult?.['source'] === 'rule-fallback'));
  const submitObjective = useSubmitObjectiveMutation(userId, language, !!opts.placement);
  const submitSubjective = useSubmitSubjectiveMutation(userId, language, !!opts.placement);
  const finalizeRun = useFinalizePracticeRunMutation(userId, language, localCompletion);

  const persisted = useMemo(() => {
    const map = new Map<string, ItemViewState>();
    for (const a of attempts) map.set(a.itemId, persistedState(a));
    return map;
  }, [attempts]);

  // 草稿与提交中状态按 userId+runId 作用域隔离：切换时清空
  const [drafts, setDrafts] = useState<Record<string, { text: string; previous: PracticeItemAttempt | undefined }>>({});
  const [pending, setPending] = useState<Record<string, string>>({});
  const [scopeKey, setScopeKey] = useState(`${userId}:${runId}`);
  useEffect(() => {
    const key = `${userId}:${runId}`;
    if (key !== scopeKey) {
      setScopeKey(key);
      setDrafts({});
      setPending({});
    }
  }, [userId, runId, scopeKey]);

  const viewStates: Record<string, ItemViewState> = useMemo(() => {
    const next: Record<string, ItemViewState> = {};
    for (const it of items) {
      const p = persisted.get(it.itemId);
      if (p && p.status !== 'PENDING' && p.status !== 'DRAFT') {
        next[it.itemId] = p;
        continue;
      }
      const pend = pending[it.itemId];
      if (pend !== undefined) {
        next[it.itemId] = { status: 'SUBMITTED', userAnswer: pend, submitting: true };
        continue;
      }
      const d = drafts[it.itemId];
      if (d !== undefined) {
        next[it.itemId] = { status: 'DRAFT', userAnswer: d.text };
        continue;
      }
      next[it.itemId] = p ?? { status: 'PENDING', userAnswer: '' };
    }
    return next;
  }, [items, persisted, drafts, pending]);

  const setDraft = (itemId: string, text: string, previous?: PracticeItemAttempt) =>
    setDrafts(p => ({ ...p, [itemId]: { text, previous } }));
  const clearDraft = (itemId: string, saved?: PracticeItemAttempt) =>
    setDrafts(p => {
      const current = p[itemId];
      if (!current) return p;
      if (saved && current.text !== saved.userAnswer) {
        return { ...p, [itemId]: { ...current, previous: saved } };
      }
      const next = { ...p };
      delete next[itemId];
      return next;
    });

  const doneCount = items.filter((it) => {
    const s = viewStates[it.itemId];
    return s?.status === 'GRADED';
  }).length;
  const progress = items.length > 0 ? (doneCount / items.length) * 100 : 0;
  const isSubmitting =
    Object.keys(pending).length > 0 ||
    submitObjective.isPending || submitSubjective.isPending ||
    finalizeRun.isPending;
  const allDone = items.length > 0 && doneCount === items.length;
  const canFinish = allDone && !isSubmitting;
  const hasBatchSubjects = items.some((it) => !isObjectiveQuestion(it.question) && it.gradingMode === 'AI_BATCH');
  const itemBusy = (itemId: string) => pending[itemId] !== undefined;

  // 仅发送题目编号和答案。错题与学习统计在整场结算时写入。
  const handleObjective = async (it: PracticeRunnerItem, answer: string) => {
    setPending((p) => ({ ...p, [it.itemId]: answer }));
    try {
      const attempt = await submitObjective.mutateAsync({
        runId, item: it, userAnswer: answer,
      });
      clearDraft(it.itemId);
      const ok = (attempt.gradingResult as { isCorrect?: boolean } | undefined)?.isCorrect ?? false;
      toast[ok ? 'success' : 'error'](ok ? '回答正确' : '答案不对，完成练习后计入错题本');
    } catch (e) {
      toast.error((e as Error).message);
      setDraft(it.itemId, answer);
    } finally {
      setPending((p) => {
        const n = { ...p };
        delete n[it.itemId];
        return n;
      });
    }
  };

  const submitAnswers = async (ready: PracticeRunnerItem[], batch: boolean) => {
    const answers = ready.map(item => {
      const draft = drafts[item.itemId];
      const previous = draft ? draft.previous : attempts.find(a => a.itemId === item.itemId);
      return { item, userAnswer: viewStates[item.itemId]!.userAnswer, previous };
    });
    if (!answers.length) {
      toast.info('没有可批量提交的主观题草稿');
      return;
    }
    setPending(p => ({ ...p, ...Object.fromEntries(answers.map(a => [a.item.itemId, a.userAnswer])) }));
    try {
      const saved = await submitSubjective.mutateAsync({ runId, items: answers, batch });
      for (const { item } of answers) clearDraft(item.itemId);
      toast.success(batch ? `已批改 ${saved.length} 题` : '已保存批改结果');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setPending(p => {
        const next = { ...p };
        for (const { item } of answers) delete next[item.itemId];
        return next;
      });
    }
  };
  const handleImmediate = (item: PracticeRunnerItem) => submitAnswers([item], false);
  const handleBatch = () => submitAnswers(items.filter(item => {
    const state = viewStates[item.itemId];
    return item.gradingMode === 'AI_BATCH' && !isAutomatic(item) && state &&
      (state.status === 'DRAFT' || state.status === 'PENDING') && !!state.userAnswer.trim();
  }), true);

  const handleFinalize = async (onCompleted?: () => void) => {
    try {
      await finalizeRun.mutateAsync(runId);
      toast.success('练习已完成，学习进度已更新');
      onCompleted?.();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return {
    viewStates, doneCount, progress, localRules, localCompletion, allDone, canFinish, isSubmitting, hasBatchSubjects,
    isBatchSubmitting: submitSubjective.isPending,
    itemBusy,
    setDraft, clearDraft, handleObjective, handleImmediate, handleBatch, handleFinalize,
    mutations: { submitObjective, submitSubjective, finalizeRun },
  };
}
