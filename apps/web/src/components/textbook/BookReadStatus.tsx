import type { useSelectedLesson } from '../../queries/textbook-reading.js';
import type { useReadingLesson } from './useReadingLesson.js';
import { Button } from '../ui/button.js';

export function BookReadStatus({ detail }: { detail: ReturnType<typeof useSelectedLesson> }) {
  if (detail.pending) return <p role="status">正在读取正文…</p>;
  if (!detail.error) return null;
  return <div role="alert" className="flex items-center gap-2 text-sm text-ink-muted">
    {detail.book ? '正文刷新失败，保留上次读取的内容。' : '教材正文读取失败。'}
    <Button size="sm" variant="outline" onClick={() => void detail.retry()}>重新读取正文</Button>
  </div>;
}

export function ReadingPositionStatus({ position }: {
  position: ReturnType<typeof useReadingLesson>['position'];
}) {
  if (position.isPending) return <p role="status">正在读取上次位置…</p>;
  if (!position.isError) return null;
  return <div role="alert">阅读位置读取失败。
    <Button variant="outline" onClick={() => void position.refetch()}>重新读取位置</Button>
  </div>;
}
