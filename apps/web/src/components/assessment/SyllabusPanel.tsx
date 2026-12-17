import { assessmentLanguage, questionKind, questionLabel, skillLabel } from './assessment-labels.js';
import { useState } from 'react';
import { generateId } from '@lexdistill/shared';
import { generationSlots, matchesSyllabusSlot } from '@lexdistill/learning';
import {
  GeneratedQuestionReceiptSchema, type AssessmentSyllabus, type GenerateQuestions, type SyllabusCoverage,
} from '@lexdistill/protocol';
import type { AssessmentScope } from '../../queries/assessment.js';
import { useAssessmentTask } from '../../queries/assessment-task.js';
import { Button } from '../ui/button.js';
import { ModelPicker, useTaskModel } from '../TaskModelPicker.js';
import { ModelTaskStatus } from './ModelTaskStatus.js';
import { PendingReview } from './PendingReview.js';
import { SyllabusEditor } from './SyllabusEditor.js';
import { useSyllabusForm } from './useSyllabusForm.js';

type Form = ReturnType<typeof useSyllabusForm>;

function GenerateMissing({ scope, plan, syllabus }: {
  scope: AssessmentScope; plan: SyllabusCoverage; syllabus: AssessmentSyllabus;
}) {
  const model = useTaskModel();
  const { task, start, status, check } = useAssessmentTask(scope, 'generate',
    (raw: unknown) => GeneratedQuestionReceiptSchema.parse(raw));
  const slots = generationSlots(plan);
  const count = slots.length;
  const run = () => {
    if (!model.selection) return;
    const input: GenerateQuestions = {
      requestId: generateId('fill'), token: plan.token, syllabus, model: model.selection, consent: true,
    };
    start(input);
  };
  const blocked = task.isPending || status.isPending || task.isSuccess ||
    (task.isError && !['failed','cancelled'].includes(status.data?.status ?? ''));
  return <div className="space-y-3 border-t border-line pt-4">
    <p className="text-sm leading-6 text-ink-soft">仅发送语种及以下 {count} 个位置的考点、题型和级别。来源、题库与作答留在本机。
      生成可能消耗模型额度，完成后需逐题审核。</p>
    <ul className="space-y-1 text-xs text-ink-muted">
      {slots.map((r, i) =>
        <li className="break-all" key={i}>{assessmentLanguage[syllabus.language]} · {skillLabel(r.skillId)} · {questionKind[r.type]} · {r.level ?? '不限级别'}</li>)}
    </ul>
    <ModelPicker value={model} disabled={task.isPending || status.isPending} />
    <ModelTaskStatus task={task} status={status} check={check} stopLabel="停止生成" />
    {!task.isPending && !task.isSuccess && <Button disabled={!model.selection || blocked}
      aria-label={'确认生成 ' + count + ' 题'} onClick={run}>确认生成 {count} 题</Button>}
    {task.isSuccess && <p role="status" className="text-sm text-accent-ink">已收到 {task.data.versionIds.length} 题，请先审核。</p>}
  </div>;
}

function Coverage({ form, scope }: { form: Form; scope: AssessmentScope }) {
  const [prepare, setPrepare] = useState(false);
  if (!form.coverage.isSuccess) return null;
  const p = form.coverage.data;
  const slots = generationSlots(p);
  const waiting = form.pending.data?.items.some(q => slots.some(r => matchesSyllabusSlot(r, q.content)));
  return <section className="surface-card space-y-4 rounded-2xl p-5" aria-label="覆盖清单">
    <h3 className="font-semibold">已覆盖 {p.total - p.missing} / {p.total} 题 · 总分 {p.totalPoints}</h3>
    {p.rows.map((r,i) => <div className="space-y-1 break-all" key={i}>
      <p className="text-sm font-medium">{skillLabel(r.skillId)} · {questionKind[r.type]} · {r.level || '不限级别'}
        {' · '}{r.matches.length} / {r.count} 题{r.missing > 0 && <span className="text-accent-ink"> · 缺 {r.missing} 题</span>}</p>
      {r.matches.map(m => <p key={m.originId} className="text-xs leading-5 text-ink-muted">
        {m.label} · {questionLabel(m.sourceKind, m.originId, m.externalId)} · 第 {m.revision} 版 · {m.openedBefore ? '旧材料' : '未开卷'}</p>)}
    </div>)}
    {!p.missing && <Button disabled={form.busy} onClick={form.open}>按大纲开卷</Button>}
    {form.nav.open.isError && <p role="alert" className="text-sm text-destructive">{form.nav.open.error.message} 请在我的试卷中核对。</p>}
    {p.missing > 0 && <p className="text-sm leading-6 text-ink-soft">补齐后才能开卷。可以导入文件、调整大纲或确认由 AI 补题。</p>}
    {waiting && <p className="text-sm text-accent-ink">请先审核下方题目。</p>}
    {!!p.missing && !waiting && form.pending.isSuccess && (prepare
      ? <GenerateMissing scope={scope} plan={p} syllabus={form.coverage.variables} />
      : <Button variant="outline" disabled={form.busy} onClick={() => setPrepare(true)}>准备 AI 补题</Button>)}
  </section>;
}

export function SyllabusPanel({ scope }: { scope: AssessmentScope }) {
  const form = useSyllabusForm(scope);
  return <div className="space-y-5">
    <SyllabusEditor form={form} />
    {form.coverage.isPending && <p role="status">正在核对本机题库…</p>}
    {form.coverage.isError && <p role="alert" className="text-sm text-destructive">{form.coverage.error.message}</p>}
    {form.coverage.isSuccess && <Coverage key={form.coverage.data.token} scope={scope} form={form} />}
    <PendingReview scope={scope} form={form} />
  </div>;
}
