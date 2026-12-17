import { z } from 'zod';
import { QuestionFileSchema } from './assessment-import.js';
import { AssessmentModelRequestSchema } from './assessment-model.js';
import { TargetLanguageSchema } from './profile.js';

export const MaxExamPdfBytes = 16 * 1024 * 1024;
export const MaxExamPages = 3;
const page = z.number().int().positive().max(99999);
const metadata = QuestionFileSchema.pick({ rights: true }).extend({ label: QuestionFileSchema.shape.label.max(110) });
export const PdfExamSourceSchema = metadata.extend({
  pdf: z.string().min(8).max(4 * Math.ceil(MaxExamPdfBytes / 3)),
  start: page, end: page,
}).refine(v => v.end >= v.start && v.end - v.start < MaxExamPages);
export type PdfExamSource = z.infer<typeof PdfExamSourceSchema>;
const packet = metadata.extend({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  pages: z.array(z.object({ page, png: z.string().min(8).max(16 * 1024 * 1024) }).strict()).min(1).max(MaxExamPages),
});
export const PdfExamPreviewSchema = z.object({
  userId: z.string(), language: TargetLanguageSchema, token: AssessmentModelRequestSchema.shape.token,
  expiresAt: z.string().datetime(), packet,
  progress: z.object({
    completed: z.array(page).max(99999), totalPages: page, nextPage: page.nullable(),
    blocked: z.enum(['completed','running','unconfirmed']).nullable(),
    retryRevision: AssessmentModelRequestSchema.shape.token.nullable(),
  }).strict(),
}).strict();
export const PdfExamRequestSchema = AssessmentModelRequestSchema.extend({ packet, retryRevision: AssessmentModelRequestSchema.shape.token.optional() });
export type PdfExamRequest = z.infer<typeof PdfExamRequestSchema>;
