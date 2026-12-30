import { lazy, useState } from 'react';
import { StudyPanelBoundary } from './StudyPanelBoundary.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { useLocalTextbookTitles } from '../../queries/textbook-library.js';
import { PasteTextbook } from '../importer/PasteTextbook.js';
import { LocalPdfScan } from './LocalPdfScan.js';
import { Button } from '../ui/button.js';
import { LocalTextbookInspection } from './LocalTextbookInspection.js';
import { usesLocalReview } from '../../platform/local-review.js';

const LocalTextbookReader = lazy(() => import('./LocalTextbookReader.js'));

export default function LocalTextbooks({ language, userId }: { language: TrackLanguage; userId: string }) {
  const query = useLocalTextbookTitles(userId, language);
  const [selected, select] = useState<string>();
  const books = query.data;
  const entry = books?.find(book => book.documentId === selected);
  return <section aria-label="本地教材" className="space-y-4 rounded-xl border border-line p-4">
    <h2 className="font-semibold">本地教材</h2>
    <p className="text-sm text-ink-muted">切换章节不会改写阅读位置。点击“记住本章”可设置下次打开的位置，划选正文可添加批注。</p>
    {query.isPending && <p role="status">正在读取教材…</p>}
    {query.isError && <div role="alert">{query.data ? '刷新失败，当前显示上次读取的教材。' : query.error.message}
      <Button variant="outline" onClick={() => void query.refetch()}>重新读取教材</Button>
    </div>}
    {query.isSuccess && !books?.length && <p>当前语种还没有教材。</p>}
    <PasteTextbook key={userId} userId={userId} />
    {usesLocalReview(userId) && <LocalPdfScan key={'scan-'+language} language={language} />}
    {usesLocalReview(userId) && <LocalTextbookInspection key={language}
      visible={books?.map(book => book.documentId) ?? []} onOpen={select} />}
    <nav aria-label="选择教材" className="flex flex-wrap gap-2">
      {books?.map(book => <Button key={book.documentId} aria-pressed={entry === book}
        variant={entry === book ? 'default' : 'outline'} onClick={() => select(book.documentId)}>{book.title}</Button>)}
    </nav>
    <StudyPanelBoundary selection={entry?.documentId} message="正在载入阅读器…">
      {entry && <LocalTextbookReader key={JSON.stringify([userId, entry.documentId])} title={entry} userId={userId}
        language={language} refreshTitles={() => void query.refetch()} />}
    </StudyPanelBoundary>
  </section>;
}
