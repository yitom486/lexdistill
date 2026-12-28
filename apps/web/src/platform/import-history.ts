import { z } from 'zod';
import { ImportEventPageSchema, ImportEventSchema, PendingChapterSchema, type ImportEvent } from '@lexdistill/document-model';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';
import { textbookRequest } from './textbook-request.js';

const owner = z.literal(DEFAULT_USER_ID);
const sequence = z.number().int().safe().nonnegative();
const receipt = z.discriminatedUnion('source', [
  z.object({ userId: owner, source: z.literal('file'), data: z.unknown() }).strict(),
  z.object({ userId: owner, source: z.literal('memory') }).strict(),
]);

type Read =
  | { kind: 'events'; traceId: string; after: number; first: number | null; through: number | null }
  | { kind: 'detail'; traceId: string; sequence: number }
  | { kind: 'history'; documentId: string; before: number | null };

async function read(request: Read) {
  const result = receipt.safeParse(await invokeLocal('local_import_history', { request }));
  if (!result.success) throw new Error('导入记录与当前档案不符，请重新读取。');
  return result.data;
}

function validIdentity(event: ImportEvent) {
  return event.userId === DEFAULT_USER_ID && Number.isSafeInteger(event.sequence) && !!event.traceId.trim();
}

export function validSummary(event: ImportEvent) {
  return validIdentity(event) &&
    ('detail' in event) === ['failed', 'error', 'rejected'].includes(event.name);
}

type SavedTimeline = { events: ImportEvent[]; fileCursor?: number };

function savedPrefix(traceId: string, cached?: SavedTimeline) {
  const first = cached?.events[0];
  if (!cached?.fileCursor || first?.traceId !== traceId || first.userId !== DEFAULT_USER_ID) return [];
  const { fileCursor, events } = cached;
  return events.at(-1)?.sequence === fileCursor ? events : events.filter(row => row.sequence <= fileCursor);
}

// A null result is reserved for a Gateway explicitly configured with an in-memory store.
export async function localImportEvents(traceId: string, signal?: AbortSignal, cached?: SavedTimeline):
  Promise<{ events: ImportEvent[]; cursor: number; fileCursor: number } | null> {
  // Never resume at the SSE cursor. A later notification can arrive before a missing row.
  const base = savedPrefix(traceId, cached);
  const events: ImportEvent[] = [];
  let cursor = base.at(-1)?.sequence ?? 0;
  let through: number | null = null;
  const invalid = '导入记录与当前任务或分页位置不符，请重新读取。';
  do {
    signal?.throwIfAborted();
    const first = base[0]?.sequence ?? events[0]?.sequence ?? null;
    const result = await read({ kind: 'events', traceId, after: cursor, first, through });
    signal?.throwIfAborted();
    if (result.source === 'memory' && through === null) return null;
    if (result.source !== 'file') throw new Error(invalid);
    if (base.length && through === null && z.object({
      traceId: z.literal(traceId), after: z.literal(cursor), reset: z.literal(true),
    }).strict().safeParse(result.data).success) {
      // Retention removed the old prefix. Start once from the first surviving event.
      return localImportEvents(traceId, signal);
    }
    const page = z.object({
      traceId: z.literal(traceId), after: z.literal(cursor), through: sequence, page: ImportEventPageSchema,
    }).safeParse(result.data);
    if (!page.success || page.data.through < cursor ||
        (through !== null && through !== page.data.through)) throw new Error(invalid);
    through = page.data.through;
    const rows = page.data.page.events;
    if (rows.length > 200) throw new Error(invalid);
    for (const row of rows) {
      if (!validSummary(row) || row.traceId !== traceId || row.sequence <= cursor || row.sequence > through) {
        throw new Error(invalid);
      }
      cursor = row.sequence;
      events.push(row);
    }
    if (page.data.page.cursor !== cursor || (cursor < through && rows.length !== 200)) throw new Error(invalid);
  } while (cursor < through);
  return { events: events.length ? base.concat(events) : base, cursor, fileCursor: cursor };
}

export async function localImportDetail(traceId: string, id: number) {
  const result = await read({ kind: 'detail', traceId, sequence: id });
  if (result.source === 'memory') return null;
  const event = ImportEventSchema.safeParse(result.data);
  if (!event.success || event.data.userId !== DEFAULT_USER_ID || event.data.traceId !== traceId ||
      event.data.sequence !== id || !('detail' in event.data)) throw new Error('导入详情与所选记录不符，请重新读取。');
  return event.data;
}

export async function localBookHistory(documentId: string, before: number | null) {
  const result = await read({ kind: 'history', documentId, before });
  if (result.source === 'memory') throw new Error('当前使用临时记录库，请在完整模式中查看。');
  const parsed = z.object({
    documentId: z.literal(documentId), before: z.literal(before),
    events: z.array(ImportEventSchema).max(30), hasMore: z.boolean(),
  }).safeParse(result.data);
  if (!parsed.success || (parsed.data.hasMore && parsed.data.events.length !== 30) ||
      parsed.data.events.some((event, i, rows) => !validIdentity(event) || 'detail' in event || event.documentId !== documentId ||
        event.sequence >= (rows[i - 1]?.sequence ?? before ?? Infinity))) {
    throw new Error('导入记录与当前教材不符，请重新读取。');
  }
  return parsed.data;
}

export async function localPendingChapters(documentId: string) {
  const result = z.object({
    documentId: z.literal(documentId), requests: z.array(PendingChapterSchema),
  }).strict().safeParse(await textbookRequest({ kind: 'pending', documentId }));
  if (!result.success ||
      new Set(result.data.requests.map(r => r.chapterId)).size !== result.data.requests.length ||
      new Set(result.data.requests.map(r => r.attemptId)).size !== result.data.requests.length) {
    throw new Error('待确认记录与当前教材不符，请重新核对。');
  }
  return result.data.requests;
}
