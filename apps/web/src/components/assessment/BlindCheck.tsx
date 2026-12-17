import { useState } from 'react';
import { generateId } from '@lexdistill/shared';
import { BlindReceiptSchema, type AssessmentModelRequest, type BlindState } from '@lexdistill/protocol';
import type { AssessmentScope } from '../../queries/assessment.js';
import { useAssessmentTask } from '../../queries/assessment-task.js';
import { ModelPicker, useTaskModel } from '../TaskModelPicker.js';
import { Button } from '../ui/button.js';
import { ModelTaskStatus } from './ModelTaskStatus.js';

export function useBlindReview(scope: AssessmentScope) {
  const [opened, setOpened] = useState<string | null>(null);
  const { task, status, start, check } = useAssessmentTask(scope, 'blind-check', (data, input: AssessmentModelRequest) => {
    const receipt = BlindReceiptSchema.parse(data);
    if (receipt.versionId !== input.token || receipt.modelId !== input.model.modelId) throw new Error('盲答回执不符，请刷新待审列表。');
    return receipt;
  });
  const busy = task.isPending || status.isPending;
  const toggle = (id: string) => {
    if (busy) return;
    setOpened(id === opened ? null : id);
    task.reset();
    status.reset();
  };
  return { opened, toggle, busy, task, status, start, check };
}

type Review = ReturnType<typeof useBlindReview>;

function Consent({ review, versionId, busy }: { review: Review; versionId: string; busy: boolean }) {
  const model = useTaskModel();
  const { task, status, check } = review;
  const confirm = () => {
    if (!model.selection || busy) return;
    review.start({ requestId: generateId('blind'), token: versionId, consent: true, model: model.selection });
  };
  return <div className="space-y-2 rounded-xl border p-3">
    <p>仅发送本题的语种、原文、题干和选项。模型会独立作答，看不到参考答案、引文标注或解析。可能消耗额度。</p>
    <ModelPicker value={model} disabled={busy} />
    <ModelTaskStatus task={task} status={status} check={check} stopLabel="停止盲答" />
    {!busy && <div className="flex flex-wrap gap-2">
      <Button variant="ghost" onClick={() => review.toggle(versionId)}>收起</Button>
      <Button aria-label="确认发送并盲答" disabled={!model.selection || task.isSuccess ||
        (task.isError && !['failed', 'cancelled'].includes(status.data?.status ?? ''))} onClick={confirm}>确认发送并盲答</Button>
    </div>}
  </div>;
}

function summary(state: BlindState, reference: string) {
  switch (state.verdict) {
    case 'agree': return '盲答选 ' + state.answer + '，与参考答案一致。仍请核对题意和依据。';
    case 'disagree': return '盲答选 ' + state.answer + '，与参考答案 ' + reference + ' 不一致。暂不收录。';
    case 'mismatch': return '盲答提示选项类型与题意可能不符。暂不收录。';
    case 'ambiguous': return '盲答提示可能有多个合理答案。暂不收录。';
    case 'unsupported': return '盲答未找到有依据的答案。暂不收录。';
    case 'running': return '盲答进行中，请稍后刷新。';
    case 'failed': return '盲答失败，未取得有效结论。可重新确认后再试。';
    case 'cancelled': return '盲答已取消，未核验。可自行审核。';
    case 'unconfirmed': return '停止状态未确认，本题暂不收录。请核对模型运行状态。';
  }
}

export function BlindCheck({ check, versionId, result, reference, busy, refresh }: {
  check: Review; versionId: string; result: BlindState | null; reference: string; busy: boolean; refresh: () => void;
}) {
  const open = check.opened === versionId;
  const retryable = !result || result.verdict === 'failed' || result.verdict === 'cancelled';
  return <div className="space-y-2">
    {result && <p role="status" className={result.verdict === 'agree' ? 'text-accent-ink' : 'text-ink-soft'}>
      {'modelId' in result && result.modelId + ' · '}{summary(result, reference)}
    </p>}
    {result?.verdict === 'running' && !check.busy && <Button size="sm" variant="outline" onClick={refresh}>刷新盲答</Button>}
    {retryable && (open ? <Consent review={check} versionId={versionId} busy={busy} /> :
      <Button variant="outline" size="sm" disabled={busy} onClick={() => check.toggle(versionId)}>独立盲答</Button>)}
  </div>;
}
