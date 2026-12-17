import { MaxExcerptCharacters, MaxGenerationBatch } from '@lexdistill/protocol';
import { Button } from '../ui/button.js';
import type { useImportForm } from './useImportForm.js';

export function ExcerptPicker({ source }: { source: ReturnType<typeof useImportForm> }) {
  const { excerpts, busy, read } = source;
  const { items, size, candidate, error, add, remove } = excerpts;
  const disabled = busy || read.isError;
  return <div className="space-y-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" disabled={disabled || !candidate || !!error} onClick={add}>加入选段</Button>
      <span className="text-xs text-ink-muted">已选 {items.length}/{MaxGenerationBatch} 段 · {size}/{MaxExcerptCharacters} 字符</span>
    </div>
    {error && <p role="status" className="text-xs text-ink-muted">{error}</p>}
    {items.length > 0 && <>
      <ol className="space-y-2">
        {items.map((item, i) => <li key={item.start} className="flex items-center gap-3 rounded-lg bg-surface-dim px-3 py-2">
          <span>{i + 1}</span>
          <p className="line-clamp-2 min-w-0 flex-1 break-words">{item.text}</p>
          <Button variant="ghost" size="sm" aria-label={'移除选段 ' + (i + 1)} disabled={disabled}
            onClick={() => remove(i)}>移除</Button>
        </li>)}
      </ol>
      <p className="text-xs text-ink-muted">仅预览已加入的段落，每段一题。编辑原文将清空选段。</p>
    </>}
  </div>;
}
