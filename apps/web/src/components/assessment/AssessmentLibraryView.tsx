import { LibraryReview } from './PendingReview.js';
import { questionKind, questionLabel, skillLabel } from './assessment-labels.js';
import { useState } from 'react';
import { generateId } from '@lexdistill/shared';
import { useAssessmentLibrary, type AssessmentScope } from '../../queries/assessment.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group.js';
import { useAssessmentNavigation } from './useAssessmentNavigation.js';

const status = { pending: '待审', approved: '可用', excluded: '已停用' };
const pageSize = 20;
const filterLabel = '按考点、来源、难度或题号筛选';
const rights = new Map([['authorized', '获授权'], ['original', '本人原创'], ['open', '开放许可']]);

export function AssessmentLibraryView({ scope, onImport }: { scope: AssessmentScope; onImport: () => void }) {
  const query = useAssessmentLibrary(scope);
  const nav = useAssessmentNavigation(scope);
  const [reviewing, setReviewing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(0);
  if (query.isError) return <p role="alert">读取题库失败。<Button variant="outline" onClick={() => void query.refetch()}>重试</Button></p>;
  if (query.isPending) return <p role="status">正在读取题库…</p>;
  const { items } = query.data;
  if (reviewing) return <LibraryReview scope={scope} back={() => setReviewing(false)} />;
  const pendingCount = items.filter(item => item.state === 'pending').length;
  if (!items.length) return <section className="surface-card space-y-3 rounded-2xl p-6">
    <h3 className="text-lg font-semibold text-ink">添加第一份练习</h3>
    <p className="text-sm text-ink-muted">从文件、网址或剪贴板添加题库，也可以选一段原文让 AI 出题。审核后即可离线练习。</p>
    <Button variant="outline" onClick={onImport}>选择文件或查看示例</Button>
  </section>;
  const visible = items.filter(q => [skillLabel(q.skillId), q.level, ...q.origins.flatMap(o =>
    [questionLabel(o.provenance.kind, o.id, o.externalId), o.externalId, o.provenance.label])]
    .some(field => field?.toLowerCase().includes(filter.trim().toLowerCase())));
  const offset = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1)) * pageSize;
  const shown = visible.slice(offset, offset + pageSize);
  const available = new Set(items.filter(q => q.state === 'approved').map(q => q.origins[0]!.id));
  const ids = selected.filter(id => available.has(id));
  const disabled = !ids.length || ids.length > 50 || nav.open.isPending || ids.length !== selected.length;
  const start = (mode: 'practice' | 'exam') => nav.start({ mode, origins: ids, requestId: generateId(mode) });
  return <section className="space-y-4" aria-label="选择练习题">
    {pendingCount > 0 && <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
      <div className="space-y-1">
        <h3 className="font-semibold">{pendingCount} 题等待审核</h3>
        <p className="text-sm text-ink-soft">核对答案和原文后再加入练习。可选择让 AI 独立作答。</p>
      </div>
      <Button disabled={nav.open.isPending} onClick={() => setReviewing(true)}>继续审核</Button>
    </div>}
    <div className="flex flex-wrap items-end justify-between gap-3">
      <Input className="min-w-0 flex-auto" type="search" label={filterLabel} aria-label={filterLabel} value={filter}
        onChange={value => { setFilter(value); setPage(0); }} />
      <Button variant="outline" disabled={!selected.length} onClick={() => setSelected([])}>清空已选 {selected.length}</Button>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <p className="mr-auto text-xs text-ink-muted">已选 {selected.length} / 50 题，保留跨页选择。交卷后公开答案。</p>
      <Button variant="outline" disabled={disabled} onClick={() => start('exam')}>开始模拟考试</Button>
      <Button disabled={disabled} onClick={() => start('practice')}>开始练习</Button>
    </div>
    {ids.length !== selected.length && <p role="alert">部分题目已变化，请清空后重选。</p>}
    {nav.open.isError && <p role="alert" className="text-sm text-destructive">{nav.open.error.message} 请先在我的试卷中核对。</p>}
    {!visible.length && <p className="text-sm text-ink-muted">没有符合筛选条件的题目。</p>}
    <ToggleGroup multiple className="flex-col" aria-label="题库选题" value={ids}
      onValueChange={values => setSelected(values.map(String))}>
      {shown.map(item => {
        const source = item.origins[0]!;
        const title = questionLabel(source.provenance.kind, source.id, source.externalId);
        return <ToggleGroupItem key={source.id} className="w-full min-w-0 justify-between text-left"
          disabled={item.state !== 'approved' || (!ids.includes(source.id) && ids.length >= 50) || nav.open.isPending}
          aria-label={'选择 ' + title} value={source.id}>
          <span className="min-w-0 space-y-1 break-all">
            <span className="block font-medium">{title} · {questionKind[item.type]} · {skillLabel(item.skillId)} {item.level}</span>
            {item.origins.map(({ id, provenance, revision, externalId }) => <span key={id} className="block text-xs text-ink-muted">
              {provenance.label} · {id !== source.id && questionLabel(provenance.kind, id, externalId) + ' · '}第 {revision} 版 · {rights.get(provenance.rights) ?? provenance.rights} {provenance.url} {provenance.model}
            </span>)}
          </span>
          <span className="shrink-0 text-xs text-ink-soft">{ids.includes(source.id) ? '已选' : status[item.state]} · 已答 {item.practiceCount} 次</span>
        </ToggleGroupItem>;
      })}
    </ToggleGroup>
    {visible.length > pageSize && <div className="flex items-center justify-center gap-4">
      <Button variant="outline" disabled={offset === 0} onClick={() => setPage(offset / pageSize - 1)}>上一页</Button>
      <span className="text-sm">{offset + 1}–{offset + shown.length} / {visible.length}</span>
      <Button variant="outline" disabled={offset + pageSize >= visible.length} onClick={() => setPage(offset / pageSize + 1)}>下一页</Button>
    </div>}
  </section>;
}
