import { useState, type Dispatch, type SetStateAction } from 'react';
import type { AnnotationCursor } from '../../platform/textbook-request.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import type { TextbookBook, TextbookLesson } from '../../models/textbook.js';
import { useAnnotationsQuery } from '../../queries/textbook-annotations.js';
import type { ShelfBook } from '../../platform/textbook-shelf.js';
import { useReadingLesson } from '../textbook/useReadingLesson.js';
import { useTextbookShelfQuery } from '../../queries/textbook-library.js';
import { BookReadStatus, ReadingPositionStatus } from '../textbook/BookReadStatus.js';
import { PasteTextbook } from '../importer/PasteTextbook.js';
import { ContentResultView } from '../importer/monitor/ContentResultView.js';
import { LearningContentPanel } from '../textbook/LearningContentPanel.js';
import { PreviewExercises } from '../textbook/preview/PreviewExercises.js';
import { ExerciseHistory } from '../textbook/preview/ExerciseHistory.js';
import { readingExposure } from '../textbook/reading-exposure.js';
import { LocalLessonQuiz, BookmarkChapter, AnnotatableText, RememberWords } from './LocalTextbookActions.js';
import { Button } from '../ui/button.js';
import { LocalTextbookInspection } from './LocalTextbookInspection.js';
import { LocalImportHistory } from './LocalImportHistory.js';
import { usesLocalReview } from '../../platform/local-review.js';

function Lesson({ lesson, separateExercises }: { lesson: TextbookLesson; separateExercises?: boolean }) {
  const content = lesson.learningContent;
  if (content) return <>
    {content.material && <p className="whitespace-pre-wrap">{content.material}</p>}
    <LearningContentPanel content={separateExercises ? { ...content, exercises: [] } : content} />
  </>;
  if (lesson.content) return <ContentResultView content={lesson.content} directory={lesson.directory ?? []} />;
  return <>
    {lesson.dialogues.map(line => <p key={line.id}>
      {line.speaker && <strong>{line.speaker} · </strong>}{line.japanese}
      <span className="block text-ink-muted">{line.chinese}</span>
    </p>)}
    {lesson.vocabularies.map(word => <p key={word.id}>{word.kanji} {word.kana} · {word.chinese}</p>)}
    {lesson.grammarPoints.map(point => <p key={point.id}>{point.title} · {point.explanation}</p>)}
  </>;
}

function ChapterPages({ lesson, chapter }: {
  lesson: TextbookLesson; chapter: NonNullable<TextbookBook['canonicalAst']>['lessons'][number];
}) {
  const { startPage, endPage } = chapter;
  const { tocEntries } = lesson;
  return <>
    {startPage && <p className="text-sm text-ink-muted">
      原书第 {startPage}{endPage && endPage !== startPage ? `–${endPage}` : ''} 页
    </p>}
    {tocEntries && tocEntries.length > 1 && <ol aria-label="原书目录" className="space-y-1 text-sm text-ink-muted">
      {tocEntries.map(entry => <li key={entry.id}>{entry.title} · 第 {entry.startPage} 页</li>)}
    </ol>}
  </>;
}

function BookAnnotations({ documentId, userId, cursors, setCursors }: {
  documentId: string; userId: string; cursors: AnnotationCursor[]; setCursors: Dispatch<SetStateAction<AnnotationCursor[]>>;
}) {
  const notes = useAnnotationsQuery(documentId, userId, cursors.at(-1) ?? null);
  const next = notes.data?.next;
  return <section aria-label="我的批注" className="space-y-2 border-t border-line pt-4">
    <h4 className="font-semibold">我的批注 · 全书</h4>
    {(cursors.length > 0 || next) && <nav aria-label="批注翻页" className="flex gap-2">
      {cursors.length > 0 && <Button size="sm" variant="outline"
        onClick={() => setCursors(prev => prev.slice(0, -1))}>较新批注</Button>}
      {next && <Button size="sm" variant="outline"
        onClick={() => setCursors(prev => [...prev, next])}>更早批注</Button>}
    </nav>}
    {notes.isPending && <p role="status">正在读取批注…</p>}
    {notes.isError && <div role="alert">{notes.data ? '批注刷新失败，保留上次读取的批注。' : '批注读取失败。'}
      <Button variant="outline" onClick={() => void notes.refetch()}>重新读取批注</Button>
    </div>}
    {notes.isSuccess && !notes.data.annotations.length && <p className="text-sm text-ink-muted">
      {cursors.length ? '没有更早的批注。' : '这本教材还没有批注。'}
    </p>}
    <ul className="space-y-3">
      {notes.data?.annotations.map(item => <li key={item.id}>
        {item.pageNumber && <span className="text-sm text-ink-muted">第 {item.pageNumber} 页</span>}
        <blockquote className="whitespace-pre-wrap">{item.quote}</blockquote>
        {item.note && <p className="whitespace-pre-wrap text-ink-muted">{item.note}</p>}
      </li>)}
    </ul>
  </section>;
}

function Book({ entry, userId, language }: { entry: ShelfBook; userId: string; language: TrackLanguage }) {
  const [cursors, setCursors] = useState<AnnotationCursor[]>([]);
  const { position, nodeId, choose, detail } = useReadingLesson(entry, userId);
  const { book, lesson } = detail;
  return <>
    <ReadingPositionStatus position={position} />
    {position.data !== undefined && <nav aria-label="教材章节" className="flex flex-wrap gap-2">
      {entry.chapters.map(item => <Button key={item.id} aria-pressed={item.id === nodeId}
        variant={item.id === nodeId ? 'default' : 'outline'} onClick={() => choose(item.id)}>{item.title}</Button>)}
    </nav>}
    <BookReadStatus detail={detail} />
    {!entry.chapters.length && <p>暂无可读章节。</p>}
    {book?.owned && <LocalImportHistory documentId={entry.documentId} lessons={entry.chapters} textImport={book.textImport} />}
    {book && lesson && <Chapter key={lesson.id} book={book} lesson={lesson} language={language} userId={userId}
      bookmarked={position.data?.lessonId === lesson.id} onAnnotated={() => setCursors([])} />}
    <BookAnnotations documentId={entry.documentId} userId={userId} cursors={cursors} setCursors={setCursors} />
  </>;
}

function Chapter({ book, lesson, userId, language, bookmarked, onAnnotated }: {
  onAnnotated: () => void;
  book: TextbookBook; lesson: TextbookLesson; userId: string; language: TrackLanguage; bookmarked: boolean;
}) {
  const exposure = readingExposure(book, lesson);
  const practice = book.canPractice && lesson.learningContent?.exercises.length ? lesson.learningContent : undefined;
  const chapter = book.canonicalAst?.lessons.find(item => item.id === lesson.id);
  const status = chapter?.status;
  return <article className="space-y-4 break-words">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{lesson.title}</h3>
      {book.documentId && <BookmarkChapter key={`bookmark-${lesson.id}`} userId={userId} documentId={book.documentId}
        lessonId={lesson.id} current={bookmarked} />}
    </div>
    {chapter && <ChapterPages lesson={lesson} chapter={chapter} />}
    {book.documentId && status !== 'pending' && status !== 'failed' && usesLocalReview(userId) &&
      <LocalLessonQuiz key={`quiz-${lesson.id}`} userId={userId} documentId={book.documentId} lessonId={lesson.id} language={language} />}
    {status === 'pending' && <p>本章尚未提取完成。</p>}
    {status === 'failed' && <p>本章提取失败，仅显示已保存内容。</p>}
    {book.documentId ? <AnnotatableText onSaved={onAnnotated} key={`body-${lesson.id}`} documentId={book.documentId} userId={userId}>
      <Lesson lesson={lesson} separateExercises={!!practice} />
    </AnnotatableText> : <Lesson lesson={lesson} />}
    {exposure && <RememberWords key={`words-${lesson.id}`} userId={userId} input={exposure} />}
    {book.documentId && practice ? <PreviewExercises key={`exercises-${lesson.id}`} exercises={practice.exercises}
      offlineOwner={userId} temporary={false} scope={{
        documentId: book.documentId, chapterId: lesson.id, chapterTitle: lesson.title, language,
        knowledge: practice.grammar.map(({ title, explanation }) => ({ title, explanation })), rubricVersion: 'textbook-grade-v1',
      }} /> : book.documentId && book.owned && <ExerciseHistory key={`history-${lesson.id}`} userId={userId}
      documentId={book.documentId} chapterId={lesson.id} />}
  </article>;
}

export default function LocalTextbooks({ language, userId }: { language: TrackLanguage; userId: string }) {
  const query = useTextbookShelfQuery(userId);
  const [selected, select] = useState<string>();
  const books = query.data?.filter(book => book.language === language.toUpperCase());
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
    {usesLocalReview(userId) && <LocalTextbookInspection key={language}
      visible={books?.flatMap(book => book.documentId ? [book.documentId] : []) ?? []} onOpen={select} />}
    <nav aria-label="选择教材" className="flex flex-wrap gap-2">
      {books?.map(book => <Button key={book.documentId} aria-pressed={entry === book}
        variant={entry === book ? 'default' : 'outline'} onClick={() => select(book.documentId)}>{book.title}</Button>)}
    </nav>
    {entry && <Book language={language} key={JSON.stringify([userId, entry.documentId])} entry={entry} userId={userId} />}
  </section>;
}
