import { useEffect, useMemo, useRef, useState } from 'react';
import type { BankSubmissionRecord, BankSubjectiveAnswerResult } from '@lexdistill/protocol';
import { Button } from '../ui/button.js';
import { Textarea } from '../ui/textarea.js';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';
import type { BankAudioPlayer } from './useBankAudio.js';
import { BankAudioButton } from './BankAudioButton.js';
import { BankGradeButton } from './BankGradeButton.js';
import { useSubmissionIdentity } from './useSubmissionIdentity.js';
import type { GenerationStudentItem, ReleasedQuestion } from '../../queries/generation.js';
import { useSubmitBankObjectiveMutation, useSubmitBankSubjectiveMutation } from '../../queries/generation.js';

interface ObjectiveFeedback { isCorrect: boolean; correctAnswer: string; explanation: string }

/** 把已保存的排序答案切回分块索引（贪心最长匹配；失败回空，由用户重排）。 */
export function restoreOrderIndices(chunks: string[], saved: string): number[] {
  const used = new Array<boolean>(chunks.length).fill(false);
  const out: number[] = [];
  let text = saved;
  while (text.length > 0) {
    let matched = -1;
    for (let index = 0; index < chunks.length; index++) {
      if (used[index]) continue;
      const chunk = chunks[index]!;
      const best = matched < 0 ? '' : chunks[matched]!;
      if (text.startsWith(chunk) && chunk.length > best.length) matched = index;
    }
    if (matched < 0) return [];
    used[matched] = true;
    out.push(matched);
    text = text.slice(chunks[matched]!.length).trimStart();
  }
  return out.length === chunks.length ? out : [];
}

/** 索引序列拼回作答字符串（与后端归一口径一致：空格连接）。 */
export function joinOrderIndices(chunks: string[], order: number[]): string {
  return order.map(index => chunks[index] ?? '').join(' ');
}

function isBankObjective(type: GenerationStudentItem['answer']['type']) {
  return type === 'MULTIPLE_CHOICE' || type === 'FILL_BLANK' || type === 'REORDER';
}

/**
 * 单题卡：输入与判分状态以后端保留为准，本地只做受控输入。
 * 作答态隐藏答案作答，复盘态按后端资格展示完整快照。
 */
export function BankQuestionCard({ player, userId, taskId, paperId, item, index = 0, reviewQuestion, submissions, allowGrading }: {
  userId: string; taskId: string; paperId: string; item: GenerationStudentItem | ReleasedQuestion;
  index?: number | undefined;
  player: BankAudioPlayer;
  reviewQuestion: ReleasedQuestion | null;
  submissions: BankSubmissionRecord[]; allowGrading: boolean;
}) {
  const maskTextEnabled = usePreferencesStore(s => s.maskTextEnabled);
  const submitObjective = useSubmitBankObjectiveMutation(userId, item.language);
  const submitSubjective = useSubmitBankSubjectiveMutation(userId, item.language);
  const identity = useSubmissionIdentity(paperId, item.id, submissions);
  const stored = submissions.length > 0 ? submissions[submissions.length - 1]! : null;
  const storedAnswer = stored?.userAnswer ?? '';
  const [dirty, setDirty] = useState(false);
  const initialChoice = useMemo(() => {
    if (item.answer.type !== 'MULTIPLE_CHOICE') return null;
    const options = item.answer.options ?? [];
    return options.find(o => o.key === storedAnswer)?.key
      ?? options.find(o => o.text === storedAnswer)?.key ?? null;
  }, [item.answer, storedAnswer]);
  const [choice, setChoice] = useState<string | null>(initialChoice);
  const [text, setText] = useState(item.answer.type === 'REORDER' ? '' : storedAnswer);
  const [order, setOrder] = useState<number[]>(() =>
    item.answer.type === 'REORDER' && storedAnswer ? restoreOrderIndices(item.answer.chunks ?? [], storedAnswer) : []);
  // 后端保留晚于首渲染到达时同步输入；用户一旦编辑则以本地为准，不再覆盖。
  useEffect(() => {
    if (dirty) return;
    if (item.answer.type === 'MULTIPLE_CHOICE') {
      const options = item.answer.options ?? [];
      setChoice(options.find(o => o.key === storedAnswer)?.key
        ?? options.find(o => o.text === storedAnswer)?.key ?? null);
    } else if (item.answer.type === 'REORDER') {
      setOrder(storedAnswer ? restoreOrderIndices(item.answer.chunks ?? [], storedAnswer) : []);
    } else {
      setText(storedAnswer);
    }
  }, [storedAnswer, dirty, item.answer]);
  const [objective, setObjective] = useState<ObjectiveFeedback | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = submitObjective.isPending || submitSubjective.isPending;
  // 同步提交锁：与 disabled 双重保护同 tick 连击（R09a 评级先例）
  const submittingRef = useRef(false);
  const mounted = useRef(false);
  const liveQuestion = useRef('');
  liveQuestion.current = `${taskId}:${paperId}:${item.id}`;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const { answer } = item;
  const answerType = answer.type;
  const isObjective = isBankObjective(answerType);
  const editAnswer = () => {
    setDirty(true);
    setObjective(null);
    setError(null);
  };
  const chunks = useMemo(() => answer.type === 'REORDER' ? answer.chunks.filter(c => c.trim()) : [], [answer]);

  const submit = async () => {
    setError(null);
    if (busy || submittingRef.current) return;
    const userAnswer = (answerType === 'MULTIPLE_CHOICE' ? choice ?? '' : answerType === 'REORDER' ? joinOrderIndices(chunks, order) : text).trim();
    if (!userAnswer) { setError('请先作答再提交。'); return; }
    submittingRef.current = true;
    const questionKey = liveQuestion.current;
    const isCurrent = () => mounted.current && questionKey === liveQuestion.current;
    try {
      const id = identity.identify(userAnswer);
      const base = { taskId, paperId, questionId: item.id, submissionId: id.submissionId, userAnswer, timeSpentMs: id.timeSpentMs };
      if (isObjective) {
        const result = await submitObjective.mutateAsync(base);
        if (!isCurrent()) return;
        setObjective({ isCorrect: result.isCorrect, correctAnswer: result.correctAnswer, explanation: result.explanation });
      } else {
        await submitSubjective.mutateAsync(base);
      }
    } catch (cause) {
      if (!isCurrent()) return;
      setError(cause instanceof Error ? cause.message : '提交失败');
    } finally {
      submittingRef.current = false;
    }
  };

  const reviewed = reviewQuestion !== null;
  const material = item.material;
  const script = reviewQuestion?.material;
  const transcriptTurns = !maskTextEnabled && script?.type === 'LISTENING' ? script.turns : null;
  const current = isObjective ? undefined : submissions.find(row => row.userAnswer.trim() === text.trim());
  const subjective = current ?? (submitSubjective.variables?.userAnswer === text.trim() ? submitSubjective.data : undefined);
  const storedObjectiveSubmission = isObjective && !dirty && stored?.status === 'GRADED' ? stored : null;

  return (
    <div className="surface-card rounded-xl p-4" aria-label={`题目 ${item.prompt.slice(0, 12)}`}>
      <div className="flex gap-3">
        <div aria-hidden className="font-mono text-xs font-bold text-ink-faint-soft pt-1 w-7 shrink-0">
          {String(index + 1).padStart(2, '0')}
        </div>
        <div className="min-w-0 flex-1 space-y-3">
      <p className="font-serif text-[15px] leading-7 text-ink">{item.prompt}</p>
      {material?.type === 'READING' && (
        <div className="rounded-lg border border-line-hairline bg-surface-coal/60 p-3 text-sm leading-6 text-ink">
          <p className="text-xs font-semibold text-ink-muted">{material.title}</p>
          <p>{material.text}</p>
        </div>
      )}
      {material?.type === 'LISTENING' && item.materialId && (
        <BankAudioButton player={player} materialId={item.materialId} turns={transcriptTurns} />
      )}
      {answerType === 'MULTIPLE_CHOICE' && !reviewed && (
        <div className="flex flex-wrap gap-2">
          {answer.options.map(option => (
            <span key={option.key} className="inline-flex items-center gap-1.5">
              <span aria-hidden className="font-serif text-xs font-bold text-ink-faint-soft w-4 text-center">
                {option.key}
              </span>
              <Button variant={choice === option.key ? 'default' : 'outline'}
                onClick={() => { editAnswer(); setChoice(option.key); }} disabled={busy} aria-label={`选项 ${option.key}`}>
                {option.text}
              </Button>
            </span>
          ))}
        </div>
      )}
      {answerType === 'FILL_BLANK' && !reviewed && (
        <input aria-label="填空答案" value={text} onChange={event => { editAnswer(); setText(event.target.value); }} disabled={busy}
          className="block w-full rounded-lg border border-line-hairline bg-surface-coal/60 p-2 text-ink" />
      )}
      {answerType === 'REORDER' && !reviewed && (
        <div className="space-y-2">
          <div className="flex min-h-10 flex-wrap gap-2 rounded-lg border border-line-hairline p-2" aria-label="已选顺序">
            {order.map((chunkIndex, position) => <span key={position} className="rounded-md border border-line-hairline bg-surface-coal px-2 py-1 text-xs text-ink">{chunks[chunkIndex]}</span>)}
          </div>
          <div className="flex flex-wrap gap-2">
            {chunks.map((chunk, chunkIndex) => order.includes(chunkIndex) ? null : (
              <Button key={chunkIndex} variant="outline" onClick={() => { editAnswer(); setOrder(o => [...o, chunkIndex]); }} disabled={busy}>{chunk}</Button>
            ))}
            <Button variant="outline" onClick={() => { editAnswer(); setOrder([]); }} disabled={busy} aria-label="清空顺序">清空</Button>
          </div>
        </div>
      )}
      {(answerType === 'SHORT_ANSWER' || answerType === 'TRANSLATION' || answerType === 'WRITING') && !reviewed && (
        <Textarea aria-label="主观作答" value={text} onChange={event => { editAnswer(); setText(event.target.value); }} disabled={busy} />
      )}
      {!reviewed && (
        <Button onClick={() => void submit()} disabled={busy} aria-label="提交本题答案">提交</Button>
      )}
      {error && <p role="alert" className="text-xs text-ink-rose-600">{error}</p>}
      {objective && (
        <p role="status" className="text-xs leading-5 text-ink">
          {objective.isCorrect ? '回答正确。' : '回答有误。'}标准答案：{objective.correctAnswer}。{objective.explanation}
        </p>
      )}
      {!objective && storedObjectiveSubmission && (
        <p role="status" className="text-xs leading-5 text-ink">
          {storedObjectiveSubmission.isCorrect ? '已作答：回答正确。' : '已作答：回答有误。'}详情请查看复盘。
        </p>
      )}
      {subjective && <WrittenFeedback result={subjective} allowGrading={allowGrading} />}
      {allowGrading && !isObjective && submissions.map(row => (
        <div key={row.submissionId} className="space-y-1">
          {row !== current && <>
            <p className="whitespace-pre-wrap break-words text-xs text-ink-muted">已保存的作答 · {row.userAnswer}</p>
            <WrittenFeedback result={row} allowGrading />
          </>}
          {row.status !== 'GRADED' && <BankGradeButton userId={userId} language={item.language}
            taskId={taskId} paperId={paperId} submission={row} />}
        </div>
      ))}
      {reviewQuestion && <ReviewDetail detail={reviewQuestion} />}
        </div>
      </div>
    </div>
  );
}

function WrittenFeedback({ result, allowGrading }: {
  result: BankSubmissionRecord | BankSubjectiveAnswerResult;
  allowGrading: boolean;
}) {
  function message() {
    if (result.status === 'GRADED') {
      if (typeof result.score !== 'number' || typeof result.isCorrect !== 'boolean') return '已批改，暂无分数。';
      return <>{result.isCorrect ? '判对' : '判错'}，得分 {Math.round(result.score * 100)} 分。{result.grading?.feedback}</>;
    }
    if (result.status === 'GRADING_FAILED') {
      if (result.gradingError === 'E_WRITING_LENGTH') return '作答已保存，请按题目要求调整字数后重新提交。';
      return allowGrading ? '批改失败，作答已保存。' : '批改失败，作答已保存。请在完整模式中重试批改。';
    }
    return allowGrading ? '已保存，待批改。暂不计分。' : '已保存，待批改。暂不计分，请在完整模式中批改。';
  }
  return <p role="status" className="text-xs leading-5 text-ink">{message()}</p>;
}

function ReviewDetail({ detail }: { detail: ReleasedQuestion }) {
  const { answer, material } = detail;
  return (
    <div className="space-y-1 rounded-lg border border-line-hairline p-3 text-xs leading-5 text-ink">
      <p>答案：{JSON.stringify(answer)}</p>
      <p>讲解：{detail.explanation}</p>
      {material?.type === 'READING' && <p>原文：{material.text}</p>}
    </div>
  );
}
