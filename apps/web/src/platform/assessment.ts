import { z } from 'zod';
import { OpenAssessmentSchema, type EvidenceChange, type ReviewQuestion, type AnswerAssessment, type OpenAssessment, type ArchiveMaterial, type AssessmentSyllabus, type QuestionFile, type ReadingMaterial, type TargetLanguageCode } from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

type Read =
  | { kind: 'library' | 'pending' | 'papers' | 'materials' | 'profile' | 'next' | 'today' }
  | { kind: 'paper' | 'status' | 'material'; id: string }
  | { kind: 'importPreview'; file: QuestionFile }
  | { kind: 'coverage'; syllabus: AssessmentSyllabus }
  | { kind: 'preview'; material: ReadingMaterial };
type Write =
  | { kind: 'review'; input: ReviewQuestion }
  | { kind: 'evidence'; id: string; input: EvidenceChange }
  | { kind: 'open'; input: OpenAssessment }
  | { kind: 'draft' | 'submit'; id: string; input: AnswerAssessment }
  | { kind: 'import'; file: QuestionFile; token: string }
  | { kind: 'archive'; material: ArchiveMaterial };

export async function assessmentDigest(text: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

async function scopedReceipt(language: TargetLanguageCode, command: 'local_assessment' | 'local_assessment_write', request: Read | Write) {
  const receipt = z.object({
    userId: z.literal(DEFAULT_USER_ID), language: z.literal(language), data: z.unknown(),
  }).strict().safeParse(await invokeLocal(command, { language, request }));
  if (!receipt.success) throw new Error('测评回执与当前档案或语种不符，请重新读取。');
  return receipt.data.data;
}

export function writeAssessment(language: TargetLanguageCode, request: Write) {
  return scopedReceipt(language, 'local_assessment_write', request);
}

const opened = z.object({ request: OpenAssessmentSchema, paper: z.unknown() }).strict();

export async function openLocalPaper(language: TargetLanguageCode, input: OpenAssessment) {
  const expected = OpenAssessmentSchema.parse(input);
  const receipt = opened.parse(await writeAssessment(language, { kind: 'open', input }));
  // Parsing both sides fixes key order and normalizes syllabus text before comparison.
  if (JSON.stringify(receipt.request) !== JSON.stringify(expected)) {
    throw new Error('开卷回执不符，请核对试卷记录。');
  }
  return receipt;
}

export function localAssessment(language: TargetLanguageCode, request: Read): Promise<unknown> {
  return scopedReceipt(language, 'local_assessment', request);
}
