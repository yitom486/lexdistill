import { z } from 'zod';
import { PracticeScoreSchema, PracticeStageStateSchema } from './practice-history.js';
import { SyllabusRowSchema, AssessmentKindSchema, AssessmentContentSchema, AssessmentProvenanceSchema, AssessmentSyllabusSchema, QuestionEvidenceSchema } from './assessment.js';
import { QuestionFileSchema } from './assessment-import.js';
import { TargetLanguageSchema } from './profile.js';

const key = z.string().min(1).max(128).regex(/^[\w.-]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const choice = z.string().trim().min(1).max(180).regex(/^[^\u0000-\u001f]+$/);
export const AssessmentModelSchema = z.object({
  runtimeId: key, modelId: choice, effort: choice.nullable(),
}).strict();
export type AssessmentModel = z.infer<typeof AssessmentModelSchema>;
export const AssessmentModelRequestSchema = z.object({
  requestId: key, token: hash, consent: z.literal(true), model: AssessmentModelSchema,
}).strict();
export type AssessmentModelRequest = z.infer<typeof AssessmentModelRequestSchema>;
export const AssessmentModelStatusSchema = z.object({
  requestId: key, action: z.enum(['questions', 'coach']),
  status: z.enum(['running', 'completed', 'cancelled', 'failed', 'unconfirmed']),
  startedAt: z.string().datetime(), finishedAt: z.string().datetime().nullable(),
}).strict();
export type AssessmentModelStatus = z.infer<typeof AssessmentModelStatusSchema>;

export const MaxGenerationBatch = 5;
export const MaxExcerptCharacters = 8000;
export const ReadingExcerptSchema = z.string().trim().min(10).max(MaxExcerptCharacters)
  .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\p{Cs}]+$/u);
export const ReadingMaterialSchema = QuestionFileSchema.pick({ label: true, rights: true, url: true }).extend({
  type: AssessmentKindSchema, text: ReadingExcerptSchema,
  additional: z.array(ReadingExcerptSchema).min(1).max(MaxGenerationBatch - 1).optional(),
}).refine(value => value.text.length + (value.additional ?? []).reduce((n,text) => n + text.length, 0) <= MaxExcerptCharacters);
export type ReadingMaterial = z.infer<typeof ReadingMaterialSchema>;
export function readingExcerpts(material: ReadingMaterial) {
  return [material.text, ...(material.additional ?? [])];
}
export const MaterialPreviewSchema = z.object({
  userId: z.string().min(1), language: TargetLanguageSchema, token: hash, material: ReadingMaterialSchema,
}).strict();
export const FocusTargetSchema = z.object({
  paperId: key, ordinal: z.number().int().min(0).max(49),
}).strict();
export type FocusTarget = z.infer<typeof FocusTargetSchema>;
export const FocusRequestSchema = AssessmentModelRequestSchema.extend({ focus: FocusTargetSchema });
export type FocusRequest = z.infer<typeof FocusRequestSchema>;

export const GenerateQuestionsSchema = z.union([
  FocusRequestSchema,
  AssessmentModelRequestSchema.extend({ syllabus: AssessmentSyllabusSchema }),
  AssessmentModelRequestSchema.extend({ material: ReadingMaterialSchema }),
]);
export type GenerateQuestions = z.infer<typeof GenerateQuestionsSchema>;
export const GeneratedQuestionReceiptSchema = z.object({
  requestId: key, versionIds: z.array(hash).min(1).max(MaxGenerationBatch),
}).strict();
export const DraftQuestionsSchema = z.object({
  questions: z.array(z.object({ content: AssessmentContentSchema, evidence: QuestionEvidenceSchema }).strict()).min(1).max(MaxGenerationBatch),
}).strict();

const score = PracticeScoreSchema;
const focusBasis = z.enum(['recent','corrected','retained','transfer']);
export const FocusContextSchema = z.object({
  language: TargetLanguageSchema,
  slots: z.tuple([SyllabusRowSchema.pick({ type: true, skillId: true, level: true })]),
  profile: z.object({
    kind: AssessmentProvenanceSchema.shape.kind,
    stage: PracticeStageStateSchema.exclude(['unknown']), priority: focusBasis,
    independent: score, recent: score, earlier: score.nullable(),
    corrected: score, retained: score, transfer: score.nullable(),
  }).strict(),
}).strict();
export const FocusPreviewSchema = z.object({
  userId: z.string().min(1), language: TargetLanguageSchema, focus: FocusTargetSchema,
  token: hash, expiresAt: z.string().datetime(), context: FocusContextSchema,
}).strict();
export type FocusPreview = z.infer<typeof FocusPreviewSchema>;

const advice = z.string().trim().min(1).max(400).regex(/^[^\u0000-\u001f]+$/);
const guidance = z.object({
  basis: focusBasis,
  method: advice, next: advice,
}).strict();
export const FocusOutputSchema = DraftQuestionsSchema.extend({
  guidance, questions: DraftQuestionsSchema.shape.questions.length(1),
});
export const FocusReceiptSchema = GeneratedQuestionReceiptSchema.extend({
  guidance, versionIds: z.tuple([hash]),
});

const blindIdentity = z.object({ requestId: key, versionId: hash, modelId: choice }).strict();
export const BlindReceiptSchema = z.union([
  blindIdentity.extend({ verdict: z.enum(['agree', 'disagree']), answer: z.string().regex(/^[A-H]$/) }),
  blindIdentity.extend({ verdict: z.enum(['ambiguous', 'unsupported', 'mismatch']), answer: z.null() }),
]);
export type BlindReceipt = z.infer<typeof BlindReceiptSchema>;
export const BlindStateSchema = z.union([
  BlindReceiptSchema,
  z.object({ requestId: key, verdict: z.enum(['running', 'failed', 'cancelled', 'unconfirmed']) }).strict(),
]);
export type BlindState = z.infer<typeof BlindStateSchema>;
export const PendingQuestionsSchema = z.object({
  userId: z.string().min(1), language: TargetLanguageSchema,
  items: z.array(z.object({
    versionId: hash, blind: BlindStateSchema.nullable(), conflict: z.string().min(1).nullable(), content: AssessmentContentSchema, provenance: AssessmentProvenanceSchema,
    createdAt: z.string().datetime(),
  }).strict()),
}).strict();
export const EvidenceChangeSchema = z.object({
  requestId: key, versionId: hash, ordinal: z.number().int().nonnegative().max(49), action: z.enum(['dispute','restore']),
}).strict();
export type EvidenceChange = z.infer<typeof EvidenceChangeSchema>;
export const ReviewQuestionSchema = z.object({
  requestId: key, versionId: hash, action: z.enum(['approve', 'reject']),
}).strict();
export type ReviewQuestion = z.infer<typeof ReviewQuestionSchema>;
export const QuestionDecisionSchema = z.object({
  versionId: hash, state: z.enum(['approved','excluded']), requestId: key,
}).strict();
