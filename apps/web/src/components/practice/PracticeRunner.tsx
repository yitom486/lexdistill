import React from 'react';
import { CheckCircle2, XCircle, Loader2, Send } from 'lucide-react';
import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';
import { Progress } from '../ui/progress.js';
import { canDraft, PracticeDraft } from './PracticeDraft.js';
import { QuestionRenderer } from './QuestionRenderer.js';
import { usePracticeRunner, isAutomatic, type PracticeRunnerItem } from '../../hooks/usePracticeRunner.js';
import type { PracticeItemAttempt } from '@lexdistill/protocol';

export type { PracticeRunnerItem };

/** P5：通用练习运行器。按题型渲染；客观题即时判定，主观题草稿暂存+批量评测+批量提交；断点恢复。 */

interface PracticeRunnerProps {
  runId: string;
  userId: string;
  items: PracticeRunnerItem[];
  attempts: PracticeItemAttempt[];
  language: 'en' | 'ja' | 'ko';
  placement?: boolean | undefined;
  offline?: boolean;
  onCompleted?: (() => void) | undefined;
}

export function PracticeRunner({ runId, userId, items, attempts, language, onCompleted, placement, offline }: PracticeRunnerProps) {
  const {
    viewStates: states, doneCount, progress, canFinish, localRules, localCompletion, hasBatchSubjects, isBatchSubmitting,
    itemBusy, setDraft, clearDraft, handleObjective, handleImmediate, handleBatch, handleFinalize, mutations,
  } = usePracticeRunner({ userId, runId, items, attempts, language, placement });
  const { finalizeRun, submitObjective, submitSubjective } = mutations;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <Badge variant="secondary">{doneCount}/{items.length} 已完成</Badge>
        <Progress value={progress} className="w-48" />
      </div>
      {localRules && items.some(it => !isAutomatic(it)) &&
        <p className="text-sm">本地规则估分只比较参考答案、文本长度和日语助词，无法判断语义。</p>}
      {submitSubjective.isError && <p role="alert" className="text-sm">{submitSubjective.error.message}</p>}
      <div className="flex flex-col gap-6">
        {items.map((it) => {
          const s = states[it.itemId] ?? { status: 'PENDING' as const, userAnswer: '' };
          const attempt = attempts.find(a => a.itemId === it.itemId);
          const update = (value: string, previous: PracticeItemAttempt | null = attempt ?? null) =>
            setDraft(it.itemId, value, previous ?? undefined);
          const ruleScore = s.grading?.['source'] === 'rule' ? s.grading['score'] : undefined;
          const renderAnswer = (value: string, change: (text: string) => void, save: () => void) => (
              <QuestionRenderer
                question={it.question}
                userAnswer={value}
                language={language}
                offline={offline}
                gradingMode={it.gradingMode}
                onAnswerChange={change}
                onSubmitObjective={(a) => handleObjective(it, a)}
                onSubmitSubjective={() => handleImmediate(it)}
                onSaveDraft={save}
                disabled={s.status !== 'PENDING' && s.status !== 'DRAFT'}
                busy={itemBusy(it.itemId)}
                submittingSubjective={itemBusy(it.itemId)}
              />
          );
          return (
            <div key={it.itemId} className="rounded-lg border border-line-slate-200-slate-700 p-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs text-ink-slate-500">{it.question.type}</span>
                {s.status === 'GRADED' ? (
                  s.isCorrect ? (
                    <Badge className="bg-tint-emerald-100 text-tone-emerald-700"><CheckCircle2 className="mr-1 h-3 w-3" />{localRules && typeof ruleScore === 'number' ? '估分达标' : '正确'}</Badge>
                  ) : (
                    <Badge className="bg-tint-rose-100 text-ink-rose-700"><XCircle className="mr-1 h-3 w-3" />需复习</Badge>
                  )
                ) : s.status === 'SUBMITTED' ? (
                  <Badge variant="secondary">{s.submitting ? '正在提交' : '已提交，等待批改'}</Badge>
                ) : s.status === 'DRAFT' ? (
                  <Badge variant="outline">草稿</Badge>
                ) : null}
              </div>
              <div className="mb-1 font-medium">{it.question.prompt}</div>
              {it.question.type !== 'LISTENING_DICTATION' && it.question.content && it.question.content !== it.question.prompt && (
                <div className="mb-3 whitespace-pre-wrap text-sm text-ink-slate-600-slate-300">
                  {it.question.content}
                </div>
              )}
              {submitObjective.isError && submitObjective.variables.item.itemId === it.itemId && s.status !== 'GRADED' &&
                <p role="alert" className="text-sm">{submitObjective.error.message}</p>}
              {!placement && s.status === 'GRADED' && !!s.grading && typeof s.grading['correctAnswer'] === 'string' && (
                <p className="text-sm">参考答案　{s.grading['correctAnswer']}　{it.question.explanation}</p>
              )}
              {localRules && s.status === 'GRADED' && typeof ruleScore === 'number' &&
                <p className="text-sm">规则估分 {ruleScore}/100　参考答案　{it.question.correctAnswer}　{it.question.explanation}</p>}
              {localRules && !isAutomatic(it) && attempt && !canDraft(it, attempt) ? (
                <>
                  <p className="whitespace-pre-wrap">我的作答　{s.userAnswer}</p>
                  {attempt.status === 'SUBMITTED' && attempt.submittedAt && !attempt.gradedAt && !attempt.gradingResult &&
                    !!attempt.userAnswer?.trim() && <Button size="sm" variant="outline" disabled={itemBusy(it.itemId)}
                      onClick={() => handleImmediate(it)}>恢复规则批改</Button>}
                </>
              ) : canDraft(it, attempt) ? (
                <PracticeDraft userId={userId} language={language} runId={runId} itemId={it.itemId}
                  attempt={attempt} disabled={itemBusy(it.itemId)} onChange={update}
                  onSaved={saved => clearDraft(it.itemId, saved)}>
                  {renderAnswer}
                </PracticeDraft>
              ) : renderAnswer(s.userAnswer, update, () => {})}
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-end gap-2 pt-2">
        {(!offline || localRules) && hasBatchSubjects && !canFinish && (
          <Button variant="outline" onMouseDown={e => e.preventDefault()} onClick={handleBatch} disabled={isBatchSubmitting}>
            {isBatchSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
            批量提交主观题
          </Button>
        )}
        {finalizeRun.isError && <p role="alert" className="text-sm">{finalizeRun.error.message}</p>}
        {!placement && (offline && !localCompletion ? <p className="text-sm">已有模型批改记录，请在完整模式完成练习。</p> :
        <Button onClick={() => handleFinalize(onCompleted)} disabled={!canFinish || finalizeRun.isPending}>
          {finalizeRun.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}
          完成练习
        </Button>)}
      </div>
    </div>
  );
}
