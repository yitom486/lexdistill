import { z } from 'zod';
import { AssessmentKindSchema, AssessmentProvenanceSchema, AssessmentSkillSchema, AssessmentStateSchema } from './assessment.js';
import { TargetLanguageSchema } from './profile.js';

export const MaxQuestionFileBytes = 1024 * 1024;
export const MaxQuestionRows = 500;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().int().positive();
const count = z.number().int().nonnegative();
// SQLite-bound identifiers must round-trip as a single readable line, including non-BMP characters.
const sourceField = z.string().trim().min(1).regex(/^[^\p{Cc}\p{Cs}]+$/u);
export const QuestionFileIdSchema = sourceField.max(160);
export const QuestionFileSchema = z.object({
  format: z.enum(['csv','json']), label: sourceField.max(180),
  url: z.string().max(1000).regex(/^[^\p{Cc}\p{Cs}]+$/u).url().refine(value => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
    } catch { return false; }
  }).nullable(),
  rights: z.enum(['original','authorized','open']),
  text: z.string().min(1).max(MaxQuestionFileBytes).refine(s => new TextEncoder().encode(s).length <= MaxQuestionFileBytes),
}).strict();
export type QuestionFile = z.infer<typeof QuestionFileSchema>;
export const ArchiveMaterialSchema = QuestionFileSchema.pick({ label: true, url: true, rights: true }).extend({
  category: sourceField.max(50),
  text: QuestionFileSchema.shape.text.refine(v => !!v.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\p{Cs}]/u.test(v)),
});
export type ArchiveMaterial = z.infer<typeof ArchiveMaterialSchema>;
export const ArchivedHeadingSchema = ArchiveMaterialSchema.omit({ text: true }).extend({
  id: digest, revision: positive, createdAt: z.string().datetime(),
});
export const ArchivedCatalogSchema = z.object({
  userId: z.string().min(1), language: TargetLanguageSchema, items: z.array(ArchivedHeadingSchema),
}).strict();
export const ArchivedMaterialSchema = ArchivedCatalogSchema.omit({ items: true }).extend({
  id: digest, material: ArchiveMaterialSchema, revision: positive,
});

export const AssessmentSourceSchema = z.object({
  format: z.enum(['csv','json','text']),
  url: QuestionFileSchema.shape.url.unwrap().refine(raw => {
    if (!z.string().url().safeParse(raw).success) return false;
    const url = new URL(raw);
    return /^https:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/i.test(raw) && !url.port &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) && !url.hostname.endsWith('.localhost');
  }),
}).strict();
export type AssessmentSource = z.infer<typeof AssessmentSourceSchema>;
export const SourceTextSchema = AssessmentSourceSchema.extend({ text: QuestionFileSchema.shape.text });
export const CommitFileSchema = QuestionFileSchema.extend({ token: digest }).strict();

export const ImportLineSchema = z.object({
  row: positive, externalId: z.string().max(160).nullable(),
  status: z.enum(['add', 'link', 'revision', 'duplicate', 'historical', 'invalid']),
  message: z.string().max(300), skillId: AssessmentSkillSchema.nullable(), type: AssessmentKindSchema.nullable(),
}).strict();
export type ImportLine = z.infer<typeof ImportLineSchema>;
export const QuestionPreviewSchema = z.object({
  digest, token: digest, lines: z.array(ImportLineSchema).min(1).max(MaxQuestionRows), changes: count, invalid: count,
}).strict();
export type QuestionPreview = z.infer<typeof QuestionPreviewSchema>;
export const ImportReceiptSchema = z.object({ digest, created: count, skipped: count }).strict();

export const LibraryItemSchema = z.object({
  versionId: digest, type: AssessmentKindSchema, state: AssessmentStateSchema, skillId: AssessmentSkillSchema,
  level: z.string().nullable(), practiceCount: count, materialKey: digest, itemKey: digest,
  origins: z.array(z.object({ id: digest, externalId: z.string(), revision: positive,
    createdAt: z.string().datetime(), provenance: AssessmentProvenanceSchema }).strict()).nonempty(),
}).strict();
export type LibraryItem = z.infer<typeof LibraryItemSchema>;
export const AssessmentLibrarySchema = z.object({
  userId: z.string().min(1), language: TargetLanguageSchema, items: z.array(LibraryItemSchema),
}).strict();
export type AssessmentLibrary = z.infer<typeof AssessmentLibrarySchema>;
