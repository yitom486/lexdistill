import { questionKind, questionLabel, skillLabel } from './assessment-labels.js';
import { Plus, Trash2 } from 'lucide-react';
import type { useSyllabusForm } from './useSyllabusForm.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group.js';

export function CoverageDetails({ form }: { form: ReturnType<typeof useSyllabusForm> }) {
  if (!form.coverage.isSuccess) return null;
  const p = form.coverage.data;
  return <>
    <h3 className="font-semibold">已覆盖 {p.total - p.missing} / {p.total} 题 · 总分 {p.totalPoints}</h3>
    {p.rows.map((r,i) => <div className="space-y-1 break-all" key={i}>
      <p className="text-sm font-medium">{skillLabel(r.skillId)} · {questionKind[r.type]} · {r.level || '不限级别'}
        {' · '}{r.matches.length} / {r.count} 题{r.missing > 0 && <span className="text-accent-ink"> · 缺 {r.missing} 题</span>}</p>
      {r.matches.map(m => <p key={m.originId} className="text-xs leading-5 text-ink-muted">
        {m.label} · {questionLabel(m.sourceKind, m.originId, m.externalId)} · 第 {m.revision} 版 · {m.openedBefore ? '旧材料' : '未开卷'}</p>)}
    </div>)}
    {!p.missing && <Button disabled={form.busy} onClick={form.open}>按大纲开卷</Button>}
    {form.nav.open.isError && <p role="alert" className="text-sm text-destructive">{form.nav.open.error.message} 请核对试卷记录。</p>}
  </>;
}

export function SyllabusEditor({ form, offline = false }: { form: ReturnType<typeof useSyllabusForm>; offline?: boolean }) {
  const { draft, edit, row, remove, add, busy, valid, check } = form;
  return <section aria-label="编辑大纲" className="surface-card space-y-5 rounded-2xl p-5 sm:p-6">
    <div>
      <h3 className="text-lg font-semibold">{offline ? '检查题库覆盖' : '组一份模拟卷'}</h3>
      <p className="mt-1 text-sm leading-6 text-ink-muted">每题用一份不同的材料，每卷最多 50 题。级别按来源标注匹配，未做难度校准。</p>
    </div>
    <div className="grid gap-3 sm:grid-cols-3">
      <Input label="大纲名称" aria-label="大纲名称" value={draft.title} maxLength={100} disabled={busy} onChange={title => edit({ title })} />
      <Input label="来源" aria-label="大纲来源" value={draft.source} maxLength={160} disabled={busy} onChange={source => edit({ source })} />
      <Input label="版本" aria-label="大纲版本" value={draft.version} maxLength={40} disabled={busy} onChange={version => edit({ version })} />
    </div>
    <ToggleGroup className="flex-wrap" aria-label="材料要求" disabled={busy} value={[draft.materials]}
      onValueChange={([materials]) => { if (materials === 'unopened' || materials === 'any') edit({ materials }); }}>
      <ToggleGroupItem value="unopened">排除已开卷材料</ToggleGroupItem>
      <ToggleGroupItem value="any">允许复用旧材料</ToggleGroupItem>
    </ToggleGroup>
    <p className="text-xs leading-5 text-ink-muted">未开卷仅指本机没有开卷记录。自行导入和审核时可能已见过题目或答案。</p>
    {draft.rows.map((r, i) => <div key={i} className="space-y-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm font-medium">要求 {i + 1}</span>
        <ToggleGroup aria-label={'题型 ' + (i + 1)} value={[r.type]} disabled={busy}
          onValueChange={([type]) => { if (type === 'choice' || type === 'fill') row(i, { type }); }}>
          <ToggleGroupItem className="py-2" value="choice">单选</ToggleGroupItem>
          <ToggleGroupItem className="py-2" value="fill">填空</ToggleGroupItem>
        </ToggleGroup>
        <Button variant="ghost" size="icon" aria-label={'删除要求 ' + (i + 1)} disabled={busy || draft.rows.length === 1}
          onClick={() => remove(i)}><Trash2 className="size-4" /></Button>
      </div>
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
        <Input className="col-span-3" label="考点编号" aria-label={'考点 ' + (i + 1)} value={r.skillId}
          placeholder={(draft.language === 'ja' ? 'jp' : draft.language) + '.reading.detail'} maxLength={100}
          disabled={busy} onChange={skillId => row(i, { skillId })} />
        <Input label="级别" placeholder="不限" aria-label={'级别 ' + (i + 1)} value={r.level ?? ''} maxLength={40}
          disabled={busy} onChange={level => row(i, { level: level || null })} />
        <Input label="题数" aria-label={'题数 ' + (i + 1)} type="number" min={1} max={50} value={String(r.count || '')}
          disabled={busy} onChange={n => row(i, { count: Number(n) })} />
        <Input label="每题分值" aria-label={'每题分值 ' + (i + 1)} type="number" min={1} max={100} value={String(r.points || '')}
          disabled={busy} onChange={n => row(i, { points: Number(n) })} />
      </div>
    </div>)}
    {!valid && <p role="alert" className="text-sm text-destructive">请核对考点编号、语种和题量，合并重复要求。每题 1–100 分，级别可留空。</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="outline" disabled={busy || draft.rows.length >= 20} onClick={add}><Plus className="size-4" />添加要求</Button>
      <Button disabled={!valid || busy} onClick={check}>检查大纲覆盖</Button>
    </div>
  </section>;
}
