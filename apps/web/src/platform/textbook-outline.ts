import { z } from 'zod';
import {
  canonicalizeTocEntries, planTextbookTasks, SaveTextbookOutlineRequestSchema,
  SaveTextbookOutlineResultSchema, type SaveTextbookOutlineRequest, type SaveTextbookOutlineResult,
} from '@lexdistill/document-model';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

// IDs may be restored from a prior confirmation. Check their correspondence
// and parent links against the submitted order, not the transient draft IDs.
function matches(input: SaveTextbookOutlineRequest, saved: SaveTextbookOutlineResult) {
  if ((input.documentId && saved.documentId !== input.documentId) || saved.title !== input.title ||
      saved.entries.length !== input.tocEntries.length || !saved.documentId.trim()) return false;
  const expected = canonicalizeTocEntries(input.tocEntries);
  const ids = new Map(expected.map((row, i) => [row.id, saved.entries[i]!.id]));
  if (ids.size !== expected.length || new Set(ids.values()).size !== expected.length) return false;
  if (expected.some((row, index) => {
    const actual = saved.entries[index]!;
    return !actual.id.trim() || actual.title !== row.title || actual.level !== row.level ||
      actual.startPage !== row.startPage || actual.endPage !== row.endPage ||
      actual.parentId !== (row.parentId ? ids.get(row.parentId) : undefined);
  })) return false;
  const planned = planTextbookTasks(expected);
  if (!planned.ok || planned.value.length !== saved.totalEntries) return false;
  const roots = planned.value.map(task => task.root);
  const lessons = roots.filter(row => row.level === 'lesson' || row.level === 'session');
  return saved.lessonCount === (lessons.length || roots.length) &&
    saved.minPage === Math.min(...roots.map(row => row.startPage)) &&
    saved.maxPage === Math.max(...roots.map(row => row.endPage ?? row.startPage));
}

export async function saveLocalOutline(vars: SaveTextbookOutlineRequest, inspectionId?: string) {
  if (!inspectionId) throw new Error('请先重新检测当前 PDF，再保存目录。');
  const request = SaveTextbookOutlineRequestSchema.parse(vars);
  const requestId = crypto.randomUUID();
  const result = z.object({
    userId: z.literal(DEFAULT_USER_ID), requestId: z.literal(requestId), inspectionId: z.literal(inspectionId),
    data: SaveTextbookOutlineResultSchema, warning: z.string().trim().min(1).nullable(),
  }).strict().safeParse(await invokeLocal('local_save_textbook_outline', { request, requestId, inspectionId }));
  if (!result.success || !matches(request, result.data.data)) {
    throw new Error('目录保存回执与当前教材或章节不符，请重新检测后核对。');
  }
  return { ...result.data.data, warning: result.data.warning };
}
