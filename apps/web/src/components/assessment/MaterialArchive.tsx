import { useState } from 'react';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import type { useImportForm } from './useImportForm.js';

type Form = ReturnType<typeof useImportForm>;

export function MaterialLibrary({ source }: { source: Form }) {
  const { archive, busy, loadVersion, form } = source;
  return <ArchiveList archive={archive} busy={busy} loadVersion={loadVersion} hasText={!!form.text} />;
}

export function ArchiveList({ archive: { catalog, load }, busy, loadVersion, hasText = false, readOnly = false }: {
  archive: Form['archive']; busy: boolean; loadVersion: (id: string) => void; hasText?: boolean; readOnly?: boolean;
}) {
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(5);
  if (catalog.isError) return <p role="alert">无法读取原文库。<Button variant="ghost" onClick={() => void catalog.refetch()}>重试</Button></p>;
  if (catalog.isPending) return <p role="status">正在读取原文库…</p>;
  if (!catalog.data.items.length) return readOnly ? <p role="status">暂无归档原文。</p> : null;
  const action = readOnly ? '查看原文' : '载入';
  const needle = search.trim().toLowerCase();
  const rows = catalog.data.items.filter(item => [item.label, item.category, item.url].some(v => v?.toLowerCase().includes(needle)));
  return <section className="space-y-2 rounded-xl bg-surface-dim p-4" aria-label="本机原文库">
    <h4 className="font-semibold">原文库 · {catalog.data.items.length} 个版本</h4>
    <Input type="search" label="搜索原文库" aria-label="搜索原文库" value={search} placeholder="名称、分类或网址"
      onChange={value => { setSearch(value); setLimit(5); }} />
    {!rows.length && <p className="text-sm text-ink-muted">没有匹配的原文</p>}
    <ul className="max-h-64 divide-y divide-line overflow-auto">
      {rows.slice(0, limit).map(item => <li key={item.id} className="flex items-center justify-between gap-3 py-2">
        <div className="min-w-0 break-words text-sm">
          <p className="font-medium">{item.label} · 第 {item.revision} 版</p>
          <p className="break-all text-xs text-ink-muted">{item.category} · {item.createdAt.slice(0,10)} {item.url}</p>
        </div>
        <Button variant="outline" size="sm" disabled={busy || hasText}
          aria-label={action + ' ' + item.label + ' 第 ' + item.revision + ' 版'} onClick={() => loadVersion(item.id)}>{action}</Button>
      </li>)}
    </ul>
    {rows.length > limit && <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 10)}>显示更多版本</Button>}
    {hasText && <p className="text-xs text-ink-muted">切换版本前，请先保存需要的修改并清空本次输入。</p>}
    {load.isError && <p role="alert" className="text-sm text-destructive">{load.error.message}</p>}
    {load.isPending && <p role="status">正在读取原文…</p>}
    {!readOnly && load.isSuccess && <p role="status" className="text-sm text-accent-ink">已载入第 {load.data.revision} 版</p>}
  </section>;
}

export function SaveMaterial({ source }: { source: Form }) {
  const { archive: { save }, form, edit, busy, canSave, saveVersion } = source;
  return <div className="space-y-2">
    <div className="flex flex-wrap items-end gap-3">
      <Input className="min-w-0 flex-auto" label="原文分类" aria-label="原文分类" maxLength={50} disabled={busy}
        value={form.category} onChange={category => edit({ category })} />
      <Button variant="outline" disabled={busy || !canSave || save.isSuccess} onClick={saveVersion}>保存到原文库</Button>
    </div>
    <p className="text-xs leading-5 text-ink-muted">仅保存到本机，不调用模型。名称和网址相同的材料会保留历史版本。</p>
    {save.isError && <p role="alert" className="text-sm text-destructive">{save.error.message}</p>}
    {save.isSuccess && <p role="status" className="text-sm text-accent-ink">已保存第 {save.data.revision} 版</p>}
  </div>;
}
