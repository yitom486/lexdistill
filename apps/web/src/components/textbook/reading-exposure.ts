import type { TextbookBook, TextbookLesson } from '../../models/textbook.js';
import type { ReadingExposure } from '../../platform/textbook-request.js';

export function readingExposure(book: TextbookBook, lesson: TextbookLesson): ReadingExposure | undefined {
  if (!book.documentId || !book.language || !lesson.vocabularies.length) return;
  return {
    documentId: book.documentId,
    lessonId: lesson.id,
    language: book.language.toLowerCase(),
    terms: lesson.vocabularies.slice(0, 30).map(({ kanji, kana }) => ({
      headword: kanji,
      ...(kana ? { reading: kana } : {}),
    })),
  };
}
