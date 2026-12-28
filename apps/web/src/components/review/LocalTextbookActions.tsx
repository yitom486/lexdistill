import { useState, type ReactNode } from 'react';
import type { ReadingExposure } from '../../platform/textbook-request.js';
import { useRecordReadingExposuresMutation, useAddAnnotationMutation, useSaveReadingPositionMutation } from '../../queries/textbook-annotations.js';
import { Button } from '../ui/button.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { useTextbookLessonQuizMutation } from '../../queries/textbook-library.js';
import { toQuizQuestionItem } from '../../lib/quiz-question.js';
import { QuizRound } from '../practice/QuizRound.js';
import { Textarea } from '../ui/textarea.js';

type BookScope = { userId: string; documentId: string };

export function LocalLessonQuiz({ userId, documentId, lessonId, language }: BookScope & {
  lessonId: string; language: TrackLanguage;
}) {
  const quiz = useTextbookLessonQuizMutation(userId);
  const items = quiz.data?.localQuestions?.map(toQuizQuestionItem);
  return <section aria-label="本课练习" className="space-y-3">
    {items ? <>
      <Button variant="outline" onClick={() => quiz.reset()}>返回课文</Button>
      <p role="status" className="text-sm text-ink-muted">
        本课共 {quiz.data?.questions.length} 道题已收进练习队列。{items.length ? `以下是 ${items.length} 道客观题。` : '本课没有可直接判分的客观题。'}
      </p>
      {items.length > 0 && <QuizRound questions={items} language={language} offline />}
    </> : <>
      <Button variant="outline" disabled={quiz.isPending}
        onClick={() => quiz.mutate({ documentId, lessonId, language, count: 5 })}>
        {quiz.isPending ? '正在组题…' : '针对本课出题'}
      </Button>
      {quiz.isError && <p role="alert">{quiz.error.message}</p>}
    </>}
  </section>;
}

export function RememberWords({ userId, input }: { userId: string; input: ReadingExposure }) {
  const record = useRecordReadingExposuresMutation(userId);
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    <Button variant="outline" disabled={record.isPending} onClick={() => record.mutate(input)}>
      {record.isPending ? '正在记录…' : '记录本章相遇词'}
    </Button>
    {record.isError && <span role="alert">{record.error.message}</span>}
    {record.isSuccess && <span role="status">{record.data.skipped ? '今天已记录本章相遇词' : `已记录 ${record.data.recorded} 个相遇词`}</span>}
    {record.isIdle && <span className="text-ink-muted">每天一次，最多记录前 30 个词。</span>}
  </div>;
}

export function BookmarkChapter({ userId, documentId, lessonId, current }: BookScope & {
  lessonId: string; current: boolean;
}) {
  const bookmark = useSaveReadingPositionMutation(userId);
  return <div className="flex flex-wrap items-center gap-2">
    {bookmark.isError && <span role="alert">{bookmark.error.message}</span>}
    <Button variant="outline" disabled={current || bookmark.isPending}
      onClick={() => bookmark.mutate({ documentId, locator: { lessonId } })}>
      {bookmark.isPending ? '正在保存…' : current ? '已记住本章' : '记住本章'}
    </Button>
  </div>;
}

export function AnnotatableText({ userId, documentId, children, onSaved }: BookScope & { children: ReactNode; onSaved: () => void }) {
  const annotation = useAddAnnotationMutation(userId);
  const [quote, setQuote] = useState('');
  const [note, setNote] = useState('');
  function select(body: HTMLElement) {
    if (annotation.isPending) return;
    const selection = body.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!body.contains(range.commonAncestorContainer)) return;
    const text = selection.toString().trim();
    if (!text || text === quote) return;
    annotation.reset();
    setQuote(text);
  }

  return <>
    <section aria-label="本章正文" className="select-text space-y-4" data-manual-lookup="true"
      onMouseUp={event => select(event.currentTarget)} onKeyUp={event => select(event.currentTarget)}>
      {children}
    </section>
    {quote && <form className="space-y-3 rounded-xl border border-line p-4" onSubmit={event => {
      event.preventDefault();
      if (annotation.isPending) return;
      annotation.mutate({ documentId, kind: 'KEY_POINT', quote, ...(note.trim() ? { note: note.trim() } : {}) }, {
        onSuccess: () => { setQuote(''); setNote(''); onSaved(); },
      });
    }}>
      <blockquote className="whitespace-pre-wrap">{quote}</blockquote>
      <Textarea aria-label="批注内容" placeholder="写下你的想法（选填）" disabled={annotation.isPending}
        value={note} onChange={event => setNote(event.target.value)} />
      {annotation.isError && <p role="alert">{annotation.error.message}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={annotation.isPending}>{annotation.isPending ? '正在保存…' : '保存批注'}</Button>
        <Button type="button" variant="outline" disabled={annotation.isPending}
          onClick={() => { setQuote(''); setNote(''); annotation.reset(); }}>取消</Button>
      </div>
    </form>}
    {annotation.isSuccess && <p role="status">批注已保存</p>}
  </>;
}
