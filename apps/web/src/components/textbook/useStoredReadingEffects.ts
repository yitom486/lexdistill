import React from 'react';
import { readingExposure } from './reading-exposure.js';
import { useReadingFocusStore } from '../../stores/useReadingFocusStore.js';
import { type useReadingPositionQuery, useSaveReadingPositionMutation, useRecordReadingExposuresMutation } from '../../queries/textbook-annotations.js';
import type { TextbookBook, TextbookLesson } from '../../models/textbook.js';

interface ReadingEffectsInput {
  userId: string;
  currentBook: TextbookBook | undefined;
  currentLesson: TextbookLesson | undefined;
  position: ReturnType<typeof useReadingPositionQuery>;
}

/**
 * 教材阅读副作用编排：阅读焦点登记/清理、课次位置记录、
 * 开课相遇词记录。只做数据编排，不渲染。
 */
export function useStoredReadingEffects({
  userId,
  currentBook,
  currentLesson,
  position,
}: ReadingEffectsInput) {
  // P3-3 阅读焦点：打开某书某课即登记，离开教材页（卸载）即清空；
  // chat 仅凭此 store 决定是否附阅读 focus，其他页面保持 undefined。
  const setReadingFocus = useReadingFocusStore((s) => s.setReadingFocus);
  const clearReadingFocus = useReadingFocusStore((s) => s.clearReadingFocus);
  React.useEffect(() => {
    const docId = currentBook?.documentId ?? currentBook?.id;
    if (docId && currentLesson) {
      setReadingFocus({
        documentId: docId,
        lessonId: currentLesson.id,
        surface: `${currentBook?.shortTitle ?? ''} · ${currentLesson.title}`,
      });
    }
    return () => clearReadingFocus();
  }, [currentBook, currentLesson, setReadingFocus, clearReadingFocus]);

  // Only a successfully loaded lesson may advance the cursor or record new words.
  const savePosition = useSaveReadingPositionMutation(userId);
  const ready = position.data !== undefined && !position.isError;
  const documentId = currentBook?.documentId;
  const lessonId = currentLesson?.id;
  React.useEffect(() => {
    if (!ready || !documentId || !lessonId) return;
    if (position.data?.revision && position.data.lessonId === lessonId) return;
    savePosition.mutate({ documentId, locator: { lessonId } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, lessonId, ready]);

  const recordExposures = useRecordReadingExposuresMutation(userId);
  const exposedLessonRef = React.useRef<string>('');
  React.useEffect(() => {
    if (!ready || !currentBook || !currentLesson || !documentId) return;
    const key = JSON.stringify([documentId, lessonId]);
    if (exposedLessonRef.current === key) return;
    const input = readingExposure(currentBook, currentLesson);
    if (!input) return;
    exposedLessonRef.current = key;
    recordExposures.mutate(input);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, lessonId, ready]);
}
