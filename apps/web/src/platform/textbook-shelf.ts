import { z } from 'zod';
import { matchesChapter, planTextbookTasks, SavedTextbookContentSchema, type ContentDirectoryNode } from '@lexdistill/document-model';
import type { TrackLanguage } from '../learning/learning-shell.js';
import type { TextbookBook } from '../models/textbook.js';
import { documentSchema, parseDocument } from './textbooks.js';
import { convertAstToTextbookBook, convertPlannedLessons, lessonDirectory } from '../components/importer/textbook-converter.js';

export type ShelfView = 'library' | 'listening' | 'preview';

const titleSchema = z.object({
  documentId: z.string().min(1), title: z.string(), owned: z.boolean(), revision: z.string(),
  kind: z.enum(['stored', 'legacy']), language: z.enum(['JA', 'EN', 'KO']),
}).strict();

export type ShelfTitle = z.infer<typeof titleSchema>;

export function readShelfTitles(data: unknown, language: TrackLanguage): ShelfTitle[] {
  const titles = titleSchema.array().parse(data);
  const ids = new Set<string>();
  for (const title of titles) {
    if (title.language !== language.toUpperCase() || ids.has(title.documentId)) {
      throw new Error('教材列表与当前语种不符或有重复文档。');
    }
    ids.add(title.documentId);
  }
  return titles;
}

const entrySchema = titleSchema.extend({
  id: z.string(), shortTitle: z.string(), publisher: z.string().nullable(), level: z.string(),
  nodes: z.array(z.object({
    id: z.string(), title: z.string(), kind: z.enum(['unit', 'chapter', 'lesson', 'section']),
    parentId: z.string().nullable(), summary: z.string().optional(),
    startPage: z.number().int().positive().optional(), endPage: z.number().int().positive().optional(),
  }).strict()),
  matches: z.array(z.string()),
}).strict();

export interface ShelfChapter {
  id: string; title: string; subTitle: string; kind: 'lesson' | 'section'; matched: boolean;
  directory?: ContentDirectoryNode[];
}

export type ShelfBook = Pick<TextbookBook, 'id' | 'title' | 'shortTitle' | 'language' | 'publisher' | 'level' | 'totalLessons'> & {
  documentId: string;
  chapters: ShelfChapter[];
} & (
  | { kind: 'gateway'; book: TextbookBook }
  | { kind: 'stored' | 'legacy'; owned: boolean; revision: string }
);

export function readShelf(data: unknown): ShelfBook[] {
  const seen = new Set<string>();
  return entrySchema.array().parse(data).flatMap(({ nodes, matches, ...entry }) => {
    if (seen.has(entry.documentId) || (entry.kind === 'stored' && entry.id !== entry.documentId)) {
      throw new Error('教材目录的文档标识无效。');
    }
    seen.add(entry.documentId);
    // Use the same unit/lesson grouping as the reader, including older nested books.
    const tasks = planTextbookTasks(nodes.map(node => ({ ...node, level: node.kind })));
    if (!tasks.ok) {
      if (entry.kind === 'legacy') return [];
      throw tasks.error;
    }
    const included = new Set(matches);
    return [{
      ...entry, publisher: entry.publisher || '自定义导入',
      totalLessons: nodes.filter(node => node.kind === 'lesson').length,
      chapters: tasks.value.map(({ root, ancestors, entries }): ShelfChapter => ({
        id: root.id, title: root.title, subTitle: root.summary || root.title, matched: included.has(root.id),
        kind: root.kind === 'section' ? 'section' : 'lesson',
        ...(entry.kind === 'legacy' ? { directory: lessonDirectory([...ancestors, ...entries]) } : {}),
      })),
    }];
  });
}

export function readShelfDirectory(data: unknown, title: ShelfTitle) {
  const [entry] = readShelf([data]);
  if (!entry || entry.documentId !== title.documentId || entry.kind !== title.kind ||
    entry.language !== title.language || entry.owned !== title.owned || entry.revision !== title.revision) {
    throw new Error('教材目录与当前选择不符，请重新读取。');
  }
  return entry;
}

export function gatewayShelfBook(book: TextbookBook, documentId: string, view: ShelfView): ShelfBook {
  const { id, title, shortTitle, publisher, level, totalLessons } = book;
  return {
    kind: 'gateway', book: { ...book, documentId }, documentId, id, title, shortTitle,
    publisher, level, totalLessons, language: book.language ?? 'JA',
    chapters: book.lessons.map((lesson): ShelfChapter => ({
      id: lesson.id, title: lesson.title, kind: lesson.kind ?? 'lesson', subTitle: lesson.subTitle,
      matched: view === 'listening' ? lesson.dialogues.length > 0 : view === 'preview' &&
        Object.values(lesson.learningContent ?? {}).some(items => Array.isArray(items) && items.length > 0),
    })),
  };
}

type LocalBook = Exclude<ShelfBook, { kind: 'gateway' }>;

const lessonReceipt = z.object({
  nodeId: z.string(), document: documentSchema, counts: SavedTextbookContentSchema.shape.counts,
}).strict();

export function readSelectedLesson(data: unknown, entry: LocalBook, nodeId: string): TextbookBook {
  const { document: doc, counts, nodeId: returned } = lessonReceipt.parse(data);
  const chapter = entry.chapters.find(item => item.id === nodeId);
  if (!chapter || nodeId !== returned || doc.id !== entry.documentId || doc.owned !== entry.owned || doc.kind !== entry.kind) {
    throw new Error('教材正文与当前档案或课次不符。');
  }
  if (doc.kind === 'stored' ? !counts || !matchesChapter({ document: doc, counts, nodeId },
    { documentId: entry.documentId, chapterId: nodeId }) : counts !== null) {
    throw new Error('教材课次内容不完整。');
  }
  const ast = parseDocument(doc);
  if (!ast.ok) throw ast.error;
  const [root] = ast.value.lessons;
  if (!root || ast.value.lessons.length !== 1 || root.id !== nodeId ||
      ast.value.id !== entry.id || ast.value.language !== entry.language) {
    throw new Error('返回的课次与目录不符。');
  }
  const view = chapter.directory
    ? convertPlannedLessons(ast.value, [{ root, directory: chapter.directory }])
    : convertAstToTextbookBook(ast.value);
  const tocEntries = doc.kind === 'stored' ? doc.chapters[0]?.tocEntries : undefined;
  if (tocEntries && view.lessons[0]) view.lessons[0].tocEntries = tocEntries;
  return {
    ...view, totalLessons: entry.totalLessons, documentId: doc.id, owned: doc.owned,
    canPractice: doc.owned && doc.kind === 'stored',
    textImport: doc.kind === 'legacy' && doc.owned ? doc.textImport : undefined,
  };
}

const count = z.number().int().nonnegative();
const chapterStats = z.object({
  vocabulary: count, grammar: count, articles: count, sentences: count, exercises: count, material: z.boolean(),
  reader: z.object({ vocabulary: count, grammar: count, dialogues: count }).strict().optional(),
}).strict();
export type ChapterStats = z.infer<typeof chapterStats>;
export const emptyStats: ChapterStats = { vocabulary: 0, grammar: 0, articles: 0, sentences: 0, exercises: 0, material: false };

export function readLessonStats(data: unknown, entry: LocalBook) {
  const { items } = z.object({
    documentId: z.literal(entry.documentId), owned: z.literal(entry.owned),
    items: z.array(chapterStats.extend({ chapterId: z.string() })),
  }).strict().parse(data);
  const result = new Map<string, ChapterStats>();
  for (const { chapterId, ...stats } of items) {
    if (result.has(chapterId)) throw new Error('教材目录统计重复。');
    result.set(chapterId, stats);
  }
  return result;
}
