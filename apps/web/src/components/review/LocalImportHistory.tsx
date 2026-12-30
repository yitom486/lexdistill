import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TextbookBook, TextbookLesson } from '../../models/textbook.js';
import { localBookHistory, localPendingChapters } from '../../platform/import-history.js';
import { curriculumOptions } from '../../platform/curriculum.js';
import { DEFAULT_USER_ID } from '../../queries/query-keys.js';
import { ImportEventDetail } from '../importer/monitor/ImportEventDetail.js';
import { Button } from '../ui/button.js';

type Props = { documentId: string; lessons: readonly Pick<TextbookLesson, 'id' | 'title'>[] };

function Records({ documentId, lessons }: Props) {
  const [cursors, setCursors] = useState<number[]>([]);
  const before = cursors.at(-1) ?? null;
  const pending = useQuery({
    ...curriculumOptions, queryKey: ['saved-pending-chapters', DEFAULT_USER_ID, documentId],
    queryFn: () => localPendingChapters(documentId),
  });
  const log = useQuery({
    ...curriculumOptions, gcTime: 0, queryKey: ['saved-import-history', DEFAULT_USER_ID, documentId, before],
    queryFn: () => localBookHistory(documentId, before),
  });
  const events = log.data?.events ?? [];
  const last = events.at(-1)?.sequence;
  const titles = new Map(lessons.map(lesson => [lesson.id, lesson.title]));
  return <section aria-label="教材导入记录" className="space-y-3 rounded-lg border border-line p-3 text-sm">
    <p className="text-ink-muted">这里只显示本机保存的记录。请在完整模式核对任务是否仍在运行。</p>
    {pending.isPending && <p role="status">正在核对待确认章节…</p>}
    {pending.isError ? <div role="alert">待确认章节读取失败。
      <Button variant="outline" size="sm" onClick={() => void pending.refetch()}>重新核对章节</Button>
    </div> : !!pending.data?.length && <div>
      <h4 className="font-semibold">待确认章节</h4>
      <p>尚未收到最终回执，可能已计费。再次提取前请核对原请求。</p>
      {pending.data.map(row => <p key={row.chapterId}>{row.title} · {new Date(row.updatedAt).toLocaleString()}</p>)}
    </div>}
    {(before !== null || log.data?.hasMore) && <div className="flex gap-2">
      {before !== null && <Button size="sm" variant="outline"
        onClick={() => setCursors(prev => prev.slice(0, -1))}>较新记录</Button>}
      {log.data?.hasMore && last !== undefined && <Button size="sm" variant="outline"
        onClick={() => setCursors(prev => [...prev, last])}>更早记录</Button>}
    </div>}
    {log.isPending && <p role="status">正在读取导入记录…</p>}
    {log.isError && <div role="alert">{log.error.message}
      <Button size="sm" variant="outline" onClick={() => void log.refetch()}>重新读取记录</Button>
    </div>}
    {log.isSuccess && !events.length && <p>没有找到这本教材的导入记录。</p>}
    {!!events.length && <div key={before} className="max-h-96 space-y-2 overflow-auto">
      {events.map((event, index) => {
        const prev = events[index - 1];
        const day = event.occurredAt.slice(0, 10);
        const newGroup = !prev || prev.traceId !== event.traceId || prev.jobId !== event.jobId
          || prev.nodeId !== event.nodeId || prev.occurredAt.slice(0, 10) !== day;
        const label = event.nodeId ? titles.get(event.nodeId) ?? event.nodeId : '全书';
        return <div key={event.sequence}>
          {newGroup && <h5 className="mb-1 break-all text-xs font-semibold text-ink-muted">
            {label} · {day} UTC · {event.jobId ?? event.traceId}
          </h5>}
          <ImportEventDetail event={event} />
        </div>;
      })}
    </div>}
  </section>;
}

const importKinds = { text: '文本', epub: 'EPUB', mobi: 'MOBI / AZW', pdftext: '文字 PDF', pdfscan: '扫描 PDF', url: '网页' };

export function LocalImportHistory({ textImport, ...props }: Props & Pick<TextbookBook, 'textImport'>) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? '收起导入记录' : '导入记录'}
    </Button>
    {open && (textImport ? <section aria-label="教材导入记录" className="space-y-2 text-sm">
      <p className="break-words">{importKinds[textImport.kind ?? 'text']}导入完成 · {textImport.filename} · {textImport.lessons} 课</p>
      <time className="text-ink-muted" dateTime={textImport.createdAt}>{new Date(textImport.createdAt).toLocaleString()}</time>
    </section> : <Records {...props} />)}
  </>;
}
