import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { AssessmentModel } from '@lexdistill/protocol';
import { toast } from 'sonner';
import { sound } from '../../utils/audio.js';
import { fireSuccessConfetti } from '../magicui/index.js';
import { useGradeSubjectiveMutation } from '../../queries/useAgentMutations.js';
import { useLearningShell } from '../../hooks/useLearningShell.js';
import { useStudySessionStore } from '../../stores/useStudySessionStore.js';
import { createWritingSession, type WritingItem } from '../../stores/writing-session.js';

export function useSubjectiveGrading(scope: string) {
  const [store] = useState(() => createWritingSession(scope, useStudySessionStore.getState().writingResume === scope));
  useEffect(() => {
    if (useStudySessionStore.getState().writingResume === scope) {
      useStudySessionStore.setState({ writingResume: null });
    }
  }, [scope]);
  const { items, index } = useStore(store);
  const item = items[index];
  const { track } = useLearningShell();
  const grade = useGradeSubjectiveMutation();
  const busy = useRef(false);
  const [storageError, setStorageError] = useState(false);
  const [notSent, setNotSent] = useState<WritingItem>();
  const writable = store.persist?.hasHydrated();
  const save = (next: Partial<ReturnType<typeof store.getState>>) => {
    if (!writable) return false;
    try {
      store.setState(next);
      setStorageError(false);
      return true;
    } catch {
      // Zustand 更新内存后再写入存储，失败时依然保留当前输入。
      setStorageError(true);
      return false;
    }
  };
  const updateItem = (updated: WritingItem) => {
    const current = store.getState().items;
    if (current[index]?.prompt !== updated.prompt) return false;
    return save({ items: current.map((entry, i) => i === index ? updated : entry) });
  };
  const setInputSubmission = (text: string) => {
    if (item) updateItem({ prompt: item.prompt, text });
  };
  const send = (action: 'submit' | 'verify' | 'retry', model?: AssessmentModel) => {
    if (!item?.text.trim() || item.result || busy.current || grade.isPending) return;
    const { prompt, text } = item;
    const requestId = item.requestId ?? crypto.randomUUID();
    const verifyOnly = action === 'verify';
    const selection = action === 'submit' ? model : item.requestModel;
    if ((!selection && !verifyOnly) || (action !== 'submit' && !item.requestId)) return;
    const frozen = { prompt, text, requestId, ...(selection ? { requestModel: selection } : {}) };
    if (!verifyOnly && !updateItem(frozen)) {
      // persist 在写盘前更新内存，撤回未发送的请求号，保留用户刚才输入的正文。
      updateItem(item);
      setNotSent(item);
      return;
    }
    setNotSent(undefined);
    busy.current = true;
    const active = () => store.getState().items[index]?.requestId === requestId;
    grade.mutate({
      selection, verifyOnly, requestId, language: track, questionId: prompt.id, prompt: prompt.chinesePrompt,
      standardAnswer: prompt.standardAnswer, userSubmission: text.trim(), testedSkillId: prompt.testedSkillId,
    }, {
      onSuccess(result) {
        if (!active() || !result) return;
        updateItem({ ...frozen, result });
        if (store.getState().index !== index) return;
        if (result.isCorrect) {
          sound.playSuccess();
          fireSuccessConfetti();
        } else sound.playMistake();
      },
      onError(error) {
        if (active() && store.getState().index === index) toast.error(error.message);
      },
      onSettled() { busy.current = false; },
    });
  };

  const sameRequest = !!item?.requestId && item.requestId === grade.variables?.requestId;
  const absent = sameRequest && grade.isSuccess && grade.data === null;
  return {
    items, index, save, writable, storageError, setInputSubmission,
    inputSubmission: item?.text ?? '',
    gradingResult: item?.result,
    isGrading: grade.isPending,
    currentPending: sameRequest && grade.isPending,
    requestModel: item?.requestModel,
    notSent: !!item && item === notSent,
    verifying: sameRequest && grade.isPending && grade.variables?.verifyOnly,
    absent,
    unconfirmed: !!item?.requestId && !item.result && !absent && !(sameRequest && grade.isPending),
    error: sameRequest ? grade.error?.message : undefined,
    resetAnswer: () => setInputSubmission(''),
    submit: (model: AssessmentModel) => send('submit', model),
    retry: () => send('retry'),
    verify: () => send('verify'),
  };
}

export type SubjectiveGrading = ReturnType<typeof useSubjectiveGrading>;
