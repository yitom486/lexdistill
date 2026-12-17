import { useState } from 'react';
import { FocusReceiptSchema, type FocusPreview, type FocusRequest, type FocusTarget } from '@lexdistill/protocol';
import { generateId } from '@lexdistill/shared';
import type { AssessmentScope } from '../../queries/assessment.js';
import type { useFocusPreview } from '../../queries/assessment-coach.js';
import { useAssessmentTask } from '../../queries/assessment-task.js';
import { ModelPicker, useTaskModel } from '../TaskModelPicker.js';
import { Button } from '../ui/button.js';
import { assessmentLanguage, questionKind, skillLabel } from './assessment-labels.js';
import { ModelTaskStatus } from './ModelTaskStatus.js';

const dimensions = ['independent','recent','earlier','corrected','retained','transfer'] as const;
const source = { ai: '已审核 AI 题', file: '导入题', bundled: '内置题' };
const names = {
  independent: '独立首答', recent: '最近一组', earlier: '早前一组',
  corrected: '首错后重做', retained: '首对后复测', transfer: '换材料',
};
const labels = { collect: '积累样本', practice: '需要巩固', retest: '等待复测', reproduced: '跨天复现' };

type Props = {
  scope: AssessmentScope; target: FocusTarget; flow: ReturnType<typeof useFocusPreview>; review: () => void;
};

export function FocusPractice({ scope, target, flow: { preview, dismiss }, review }: Props) {
  const selected = preview.variables?.paperId === target.paperId && preview.variables.ordinal === target.ordinal;
  if (selected && preview.isSuccess) return <FocusConsent key={preview.data.token} scope={scope} data={preview.data}
    close={() => dismiss.mutate()} closing={dismiss.isPending} review={review} />;
  return <div className="space-y-2">
    <Button variant="outline" size="sm" disabled={preview.isPending || preview.isSuccess || dismiss.isPending}
      onClick={() => { dismiss.reset(); preview.mutate(target); }}>
      {selected && preview.isPending ? '正在整理本机记录…' : '预览定向练习'}
    </Button>
    {selected && preview.isError && <p role="alert" className="text-sm text-destructive">{preview.error.message}</p>}
  </div>;
}

function FocusConsent({ scope, data, close, closing, review }: {
  scope: AssessmentScope; data: FocusPreview; close: () => void; closing: boolean; review: () => void;
}) {
  const [raw, setRaw] = useState(false);
  const { context, token, focus } = data;
  const { profile, slots: [slot] } = context;
  const model = useTaskModel();
  const { task, start, status, check } = useAssessmentTask(scope, 'generate', (response: unknown, _: FocusRequest) => {
    const result = FocusReceiptSchema.parse(response);
    if (result.guidance.basis !== profile.priority || !profile[result.guidance.basis]?.total) throw new Error('请核对本次建议的依据。');
    return result;
  });
  const send = () => {
    if (model.selection) start({ focus, token, requestId: generateId('focus'), model: model.selection, consent: true });
  };
  return <section className="space-y-3 rounded-xl border border-line p-4 text-sm leading-6" aria-label="定向练习">
    <h5 className="font-semibold">本次发送的分项摘要</h5>
    <p className="break-all text-ink-soft">{assessmentLanguage[context.language]} · {skillLabel(slot.skillId)} · {questionKind[slot.type]}
      {' · '}{slot.level ?? '未标级别'} · {source[profile.kind]} · {labels[profile.stage]}</p>
    <p className="font-medium text-accent-ink">本轮重点 · {names[profile.priority]}</p>
    <dl className="grid gap-x-6 gap-y-1 rounded-lg bg-surface-dim p-3 sm:grid-cols-2">
      {dimensions.map(key => {
        const score = profile[key];
        return <div key={key} className="flex justify-between gap-2"><dt>{names[key]}</dt>
          <dd className="tabular-nums">{score?.total ? score.correct + '/' + score.total : '暂无记录'}</dd></div>;
      })}
    </dl>
    <p className="text-xs text-ink-muted">数字为答对数 / 题数，分组可能重叠。少于 3 题仅供参考。仅凭复测无法判断遗忘原因。</p>
    <Button size="sm" variant="ghost" aria-expanded={raw} onClick={() => setRaw(!raw)}>{raw ? '收起字段' : '查看原始字段'}</Button>
    {raw && <pre aria-label="定向练习数据" className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(context, null, 2)}</pre>}
    {task.isIdle && <>
      <p className="text-ink-soft">确认后，AI 会根据以上摘要讲解方法、建议下一步并出一道待审题。请先核对考点和级别标签。不会附带账号、原题或作答文本。预览 5 分钟有效，发送可能消耗额度，已发数据无法撤回。</p>
      <ModelPicker value={model} disabled={closing} />
    </>}
    <ModelTaskStatus task={task} status={status} check={check} stopLabel="停止定向练习" />
    {task.isSuccess && <div role="status" className="space-y-2 break-words border-l-2 border-line-accent pl-4">
      <p className="font-medium text-accent-ink">AI 建议 · {task.variables.model.modelId}</p>
      <p>参考{names[task.data.guidance.basis]}答对 {profile[task.data.guidance.basis]?.correct}/{profile[task.data.guidance.basis]?.total}</p>
      <p>{task.data.guidance.method}</p>
      <p>下一步 · {task.data.guidance.next}</p>
      <p className="text-xs text-ink-muted">建议仅在本页显示。新题已进入题库，审核收录后才能练习。</p>
      <Button onClick={review}>去题库审核</Button>
    </div>}
    <div className="flex flex-wrap justify-end gap-2">
      {!task.isPending && <Button variant="ghost" disabled={closing || status.isPending} onClick={close}>
        {task.isSuccess ? '收起本次建议' : '关闭预览'}</Button>}
      {task.isIdle && <Button aria-label="仅本次发送并生成一题" disabled={closing || !model.selection} onClick={send}>
        仅本次发送并生成一题</Button>}
    </div>
  </section>;
}
