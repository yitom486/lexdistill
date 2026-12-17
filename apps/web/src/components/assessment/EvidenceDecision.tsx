import type { AssessmentPaper } from '@lexdistill/protocol';
import { generateId } from '@lexdistill/shared';
import { useChangeEvidence } from '../../queries/assessment-evidence.js';
import { Button } from '../ui/button.js';

export function EvidenceDecision({ paper, ordinal }: { paper: AssessmentPaper; ordinal: number }) {
  const mutation = useChangeEvidence(paper, paper.id);
  const item = paper.items[ordinal];
  if (!item || item.state === 'pending' || paper.status !== 'submitted') return null;
  const excluded = item.state === 'excluded';
  const apply = () => mutation.mutate({
    requestId: generateId('evidence'), action: excluded ? 'restore' : 'dispute', versionId: item.versionId, ordinal,
  });
  return <div className="space-y-1 border-t border-line pt-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="max-w-lg text-xs leading-5 text-ink-muted">
        {excluded ? '可恢复这一版本的全部作答统计。' : '题目或参考答案有误？可暂停这一版本的全部作答统计和新组卷使用。'}
        原答和当时成绩保留。
      </p>
      <Button variant="outline" size="sm" disabled={mutation.isPending} onClick={apply}>
        {mutation.isPending ? '正在核对…' : excluded ? '恢复本题统计' : '暂停本题统计'}
      </Button>
    </div>
    {mutation.isError && <p role="alert" className="text-xs text-destructive">{mutation.error.message} 请核对原卷。</p>}
  </div>;
}
