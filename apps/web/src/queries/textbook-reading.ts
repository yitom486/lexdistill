import { useQuery } from '@tanstack/react-query';
import { usesLocalReview } from '../platform/local-review.js';
import { textbookRequest } from '../platform/textbook-request.js';
import { readSelectedLesson, readLessonStats, readShelfDirectory, type ChapterStats, type ShelfBook, type ShelfTitle } from '../platform/textbook-shelf.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

export function useShelfDirectory(title: ShelfTitle, userId: string) {
  const { documentId, revision, kind, language, owned } = title;
  return useQuery({
    queryKey: [...QUERY_KEYS.TEXTBOOKS, userId, 'directory', documentId, { revision, kind, language, owned }],
    networkMode: 'always', retry: false, gcTime: 0, staleTime: 5 * 60_000,
    queryFn: async () => {
      if (!usesLocalReview(userId)) throw new Error('请先选择本地档案。');
      return readShelfDirectory(await textbookRequest({ kind: 'shelfDirectory', documentId }), title);
    },
  });
}

function localEntry(entry: ShelfBook | undefined, userId: string) {
  return entry?.kind !== 'gateway' && usesLocalReview(userId) ? entry : undefined;
}

function bookKey(entry: ReturnType<typeof localEntry>) {
  if (!entry) return null;
  const { documentId, id, kind, owned, language, revision } = entry;
  return { documentId, id, kind, owned, language, revision };
}

/** Keep the response bound to its document and lesson even during rapid navigation. */
export function useSelectedLesson(entry: ShelfBook | undefined, nodeId: string | undefined, userId = DEFAULT_USER_ID) {
  const local = localEntry(entry, userId);
  const query = useQuery({
    queryKey: [...QUERY_KEYS.TEXTBOOKS, userId, 'lesson', bookKey(local), nodeId],
    enabled: !!local && !!nodeId, networkMode: 'always', retry: false, gcTime: 0, staleTime: 5 * 60_000,
    queryFn: async () => {
      if (!local || !nodeId) throw new Error('请先选择教材和课次。');
      const data = await textbookRequest({ kind: 'readLesson', documentId: local.documentId, nodeId });
      return readSelectedLesson(data, local, nodeId);
    },
  });
  const book = entry?.kind === 'gateway' ? entry.book : query.data;
  return {
    book, lesson: book?.lessons.find(lesson => lesson.id === nodeId),
    pending: !!local && !!nodeId && query.isPending, error: query.isError, retry: query.refetch,
  };
}

function gatewayStats(entry: Extract<ShelfBook, { kind: 'gateway' }>) {
  const result = new Map<string, ChapterStats>();
  for (const lesson of entry.book.lessons) {
    const content = lesson.learningContent;
    result.set(lesson.id, {
      vocabulary: content?.vocabulary.length ?? 0, grammar: content?.grammar.length ?? 0,
      articles: content?.articles.length ?? 0, sentences: content?.sentences.length ?? 0,
      exercises: content?.exercises.length ?? 0, material: !!content?.material,
      reader: { vocabulary: lesson.vocabularies.length, grammar: lesson.grammarPoints.length, dialogues: lesson.dialogues.length },
    });
  }
  return result;
}

/** Navigation counts do not depend on the current chapter. */
export function useLessonStatsQuery(entry: ShelfBook | undefined, userId = DEFAULT_USER_ID) {
  const local = localEntry(entry, userId);
  return useQuery({
    queryKey: [...QUERY_KEYS.TEXTBOOKS, userId, 'lesson-stats', bookKey(local) ?? entry?.documentId, entry?.kind],
    enabled: !!entry, networkMode: 'always', retry: false, staleTime: 5 * 60_000,
    queryFn: async () => {
      if (entry?.kind === 'gateway') return gatewayStats(entry);
      if (!local) throw new Error('请先选择本地教材。');
      return readLessonStats(await textbookRequest({ kind: 'lessonStats', documentId: local.documentId }), local);
    },
  });
}
