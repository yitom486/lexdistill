import { assessmentKey, type AssessmentScope } from '../../queries/assessment.js';
import { BlindCheck, useBlindReview } from './BlindCheck.js';
import { useIsMutating } from '@tanstack/react-query';
import { generateId } from '@lexdistill/shared';
import { useSyllabus } from '../../queries/assessment-syllabus.js';
import type { useSyllabusForm } from './useSyllabusForm.js';
import { Button } from '../ui/button.js';
import { blindSummary } from './assessment-labels.js';
import { DraftDetails } from './AssessmentDetails.js';

type Form = Pick<ReturnType<typeof useSyllabusForm>, 'review' | 'pending' | 'busy' | 'decide'>;

export function useReviewQueue(scope: AssessmentScope) {
  const { pending, review } = useSyllabus(scope);
  const decide = (versionId: string, action: 'approve' | 'reject') =>
    review.mutate({ versionId, requestId: generateId('review'), action });
  return { pending, review, decide };
}

export function LibraryReview({ scope, back, offline }: { scope: AssessmentScope } & (
  { offline: true; back?: never } | { offline?: false; back: () => void }
)) {
  const queue = useReviewQueue(scope);
  const { pending, review } = queue;
  const checking = useIsMutating({ mutationKey: [...assessmentKey(scope), 'blind-check'] });
  const busy = review.isPending || checking > 0;
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center gap-3">
      {back && <Button variant="outline" disabled={busy} onClick={back}>返回题库练习</Button>}
      {review.isSuccess && <p role="status" className="text-sm text-accent-ink">
        {review.data.state === 'approved' ? '已收录，可从题库选题。' : '已弃用此题。'}
      </p>}
    </div>
    {pending.isSuccess && !pending.data.items.length && <p role="status">当前没有待审题目。</p>}
    {offline ? <ReviewList form={{ ...queue, busy }} /> : <PendingReview scope={scope} form={{ ...queue, busy }} />}
  </section>;
}

export function PendingReview({ form, scope }: { form: Form; scope: AssessmentScope }) {
  const check = useBlindReview(scope);
  return <ReviewList form={form} check={check} />;
}

function ReviewList({ form, check }: { form: Form; check?: ReturnType<typeof useBlindReview> }) {
  const { review, pending, decide } = form;
  const busy = form.busy || check?.busy === true;
  if (pending.isPending) return <p role="status">正在读取待审题目…</p>;
  if (pending.isError) return <p role="alert">待审题目读取失败。<Button variant="ghost" onClick={() => void pending.refetch()}>重试</Button></p>;
  const queue = pending.data.items;
  if (!queue.length && !review.isError) return null;
  return <section className="space-y-3" aria-label="逐题审核">
    <h3 className="text-lg font-semibold">待审核 {queue.length} 题</h3>
    {!check && queue.some(q => q.blind?.verdict === 'running') &&
      <Button size="sm" variant="outline" disabled={pending.isFetching} onClick={() => void pending.refetch()}>刷新盲答</Button>}
    <p className="text-sm text-ink-muted">请核对原文、唯一答案、解析与难度，留意选项是否回答了题干所问。只收录有把握的题目。弃用后无法从此处找回。</p>
    {review.isError && <p role="alert" className="text-sm text-destructive">{review.error.message} 请核对题库状态。</p>}
    {queue.map(({ versionId, conflict, blind, content: q, provenance: p }) => <article key={versionId}
      className="surface-card space-y-3 break-words rounded-2xl p-5 text-sm leading-6">
      <DraftDetails content={q} provenance={p} conflict={conflict} />
      {!check && blind && q.type === 'choice' && <p role="status">{blindSummary(blind, q.answer)}</p>}
      {check && !conflict && q.type === 'choice' && <BlindCheck check={check} versionId={versionId} result={blind}
        reference={q.answer} busy={busy} refresh={() => void pending.refetch()} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={busy || blind?.verdict === 'running'} onClick={() => decide(versionId,'reject')}>弃用此题</Button>
        <Button disabled={busy || !!conflict || (blind !== null && !['agree','cancelled'].includes(blind.verdict))}
          onClick={() => decide(versionId,'approve')}>确认可用</Button>
      </div>
    </article>)}
  </section>;
}
