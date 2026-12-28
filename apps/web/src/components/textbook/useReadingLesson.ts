import { useState } from 'react';
import type { ShelfBook } from '../../platform/textbook-shelf.js';
import { useReadingPositionQuery } from '../../queries/textbook-annotations.js';
import { useSelectedLesson } from '../../queries/textbook-reading.js';

/** Both readers mount per document. Resolve the saved position before requesting any body. */
export function useReadingLesson(entry: ShelfBook, userId: string) {
  const position = useReadingPositionQuery(entry.documentId, userId);
  const [chosen, choose] = useState<string>();
  const chapter = entry.chapters.find(item => item.id === (chosen ?? position.data?.lessonId)) ?? entry.chapters[0];
  const nodeId = position.data === undefined ? undefined : chapter?.id;
  const detail = useSelectedLesson(entry, nodeId, userId);
  return { position, nodeId, choose, detail };
}
