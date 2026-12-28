import { useMemo, useState } from 'react';
import { usesLocalReview } from '../../platform/local-review.js';
import { useBankAudio } from './useBankAudio.js';
import type { BankSubmissionRecord, GenerationAudioSummary, TargetLanguageCode } from '@lexdistill/protocol';
import { Button } from '../ui/button.js';
import { BankQuestionCard } from './BankQuestionCard.js';
import { useBankSubmissionsQuery, useGenerationPaperQuery } from '../../queries/generation.js';

/**
 * 试卷视图：作答态学生卷，复盘态按后端资格逐题释放；作答保留以后端为准。
 */
export function BankPaperView({ userId, taskId, paperId, language, audio = [] }: {
  audio?: GenerationAudioSummary[];
  userId: string; taskId: string; paperId: string; language: TargetLanguageCode;
}) {
  const player = useBankAudio({ userId, taskId, paperId, language, audio, reviewOnly: false });
  const [review, setReview] = useState(false);
  const paper = useGenerationPaperQuery(userId, taskId, paperId, language, review);
  const submissions = useBankSubmissionsQuery(userId, taskId, paperId, language);
  const data = paper.data;
  const byQuestion = useMemo(() => {
    const grouped = new Map<string, BankSubmissionRecord[]>();
    for (const submission of submissions.data ?? []) {
      const list = grouped.get(submission.questionId) ?? [];
      list.push(submission);
      grouped.set(submission.questionId, list);
    }
    return grouped;
  }, [submissions.data]);
  if (paper.isPending) return <p className="text-xs text-ink-muted">试卷加载中…</p>;
  if (paper.isError) return <p role="alert" className="text-xs text-ink-rose-600">{(paper.error as Error).message}</p>;
  if (!data) return null;
  if (usesLocalReview(userId) && !review && !submissions.data) {
    if (submissions.isError) return <div role="alert">
      <p>{submissions.error.message}</p>
      <Button variant="outline" onClick={() => void submissions.refetch()}>重新读取作答记录</Button>
    </div>;
    return <p role="status">正在读取作答记录…</p>;
  }
  return (
    <div className="space-y-4">
      <div className="surface-card rounded-2xl p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <p className="font-mono text-xs tracking-wider uppercase text-ink-faint-soft">
              语言能力模拟卷 · 共 {data.items.length} 题
            </p>
            <h3 className="text-base font-serif font-bold text-ink tracking-tight mt-0.5">{data.title}</h3>
          </div>
          <Button variant="outline" size="sm" onClick={() => { player.stop(); setReview(r => !r); }} aria-label="切换复盘">
            {review ? '返回作答' : '查看复盘'}
          </Button>
        </div>
      </div>
      {submissions.isError && <p role="alert" className="text-xs text-ink-rose-600">{(submissions.error as Error).message}</p>}
      {data.items.map((entry, index) => {
        const item = 'question' in entry ? entry.question : entry;
        const detail = 'reviewed' in entry && entry.reviewed ? entry.question : null;
        return <BankQuestionCard player={player} key={entry.id} userId={userId} taskId={taskId} paperId={paperId}
          item={item} index={index} reviewQuestion={detail}
          submissions={byQuestion.get(entry.id) ?? []} allowGrading />;
      })}
    </div>
  );
}
