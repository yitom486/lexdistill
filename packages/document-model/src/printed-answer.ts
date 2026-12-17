import { z } from 'zod';

const label = z.string().trim().min(1).max(120);
export const PrintedSlotSchema = z.object({
  number:z.number().int().positive(),
  answers:z.array(z.string().trim().min(1).max(400)).min(1).max(16)
    .refine(items => new Set(items).size === items.length, '同一空的答案重复'),
}).strict();

export const PrintedGroupSchema = z.object({
  lesson:label, group:label,
  slots:z.array(PrintedSlotSchema).min(1).max(100),
}).strict();

export const PrintedKeySchema = PrintedGroupSchema.extend({
  page:z.number().int().positive(),
  endPage:z.number().int().positive().optional(),
  fingerprint:z.string().regex(/^[a-f0-9]{64}$/),
  model:label, runtime:label,
  confirmedAt:z.string().datetime(),
}).strict().refine(key => key.endPage === undefined || key.endPage === key.page + 1,'仅支持连续两页');
export type PrintedKey = z.infer<typeof PrintedKeySchema>;
