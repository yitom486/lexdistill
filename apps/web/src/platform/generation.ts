import { hashKey } from '@tanstack/react-query';
import { z } from 'zod';
import {
  BankAnswerSubmitSchema, BankObjectiveAnswerResultSchema, BankSubjectiveAnswerResultSchema, BankSubmissionListSchema,
  type GenerationAudioSummary, GenerationTaskListSchema, GenerationTaskSnapshotSchema,
  GenerationStudentPaperSchema, GenerationReviewPaperSchema, type TargetLanguageCode,
} from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

const envelope = z.object({
  userId: z.literal(DEFAULT_USER_ID), language: z.string(), request: z.record(z.string()), data: z.unknown(),
}).strict();
type Request = { kind: 'list' } | { kind: 'task'; taskId: string }
  | { kind: 'paper'; taskId: string; paperId: string; view: 'attempt' | 'review' }
  | { kind: 'submissions'; taskId: string; paperId: string };
type Paper = z.infer<typeof GenerationStudentPaperSchema> | z.infer<typeof GenerationReviewPaperSchema>;
type Language = TargetLanguageCode;

function invalid(): never {
  throw new Error('本地出题记录与当前档案、语种或试卷不符，请重新读取。');
}

export function localGeneration(language: Language, request: Extract<Request, {kind:'list'}>): Promise<z.infer<typeof GenerationTaskListSchema>>;
export function localGeneration(language: Language, request: Extract<Request, {kind:'task'}>): Promise<z.infer<typeof GenerationTaskSnapshotSchema>>;
export function localGeneration(language: Language, request: Extract<Request, {kind:'paper'}>): Promise<Paper>;
export function localGeneration(language: Language, request: Extract<Request, {kind:'submissions'}>): Promise<z.infer<typeof BankSubmissionListSchema>>;
export function localGeneration(language: Language, request: Request): Promise<unknown>;
export async function localGeneration(language: Language, request: Request) {
  const parsed = envelope.safeParse(await invokeLocal('local_generation', { language, request }));
  if (!parsed.success || parsed.data.language !== language) invalid();
  const { request: echo, data } = parsed.data;
  if (Object.keys(echo).length !== Object.keys(request).length ||
      Object.entries(request).some(([k, value]) => echo[k] !== value)) invalid();

  switch (request.kind) {
    case 'list': {
      const rows = GenerationTaskListSchema.safeParse(data);
      if (!rows.success || rows.data.some(row => row.language !== language || row.paperCount !== row.usedPapers)) invalid();
      return rows.data;
    }
    case 'task': {
      const result = GenerationTaskSnapshotSchema.safeParse(data);
      if (!result.success) invalid();
      const task = result.data;
      if (task.binding.userId !== DEFAULT_USER_ID || task.binding.taskId !== request.taskId ||
          task.config.language !== language || task.usage.usedPapers !== task.papers.length ||
          task.usage.usedAudio !== task.audio.length) invalid();
      return task;
    }
    case 'paper': {
      const schema = request.view === 'attempt' ? GenerationStudentPaperSchema : GenerationReviewPaperSchema;
      const result = schema.safeParse(data);
      if (!result.success || result.data.paperId !== request.paperId) invalid();
      const ids = new Set<string>();
      for (const item of result.data.items) {
        const question = 'question' in item ? item.question : item;
        if (item.id !== question.id || ids.has(item.id) || question.language !== language) invalid();
        ids.add(item.id);
      }
      return result.data;
    }
    case 'submissions': {
      const rows = BankSubmissionListSchema.safeParse(data);
      if (!rows.success || rows.data.some(row => row.taskId !== request.taskId || row.paperId !== request.paperId ||
          (row.status !== 'GRADED' && (row.grading !== null || row.score !== null || row.isCorrect !== null)))) invalid();
      return rows.data;
    }
  }
}

const answerEnvelope = envelope.extend({ request: z.record(z.unknown()) });
type AnswerInput = z.input<typeof BankAnswerSubmitSchema>;

async function submitAnswer(language: Language, input: AnswerInput, kind: 'objective' | 'subjective') {
  const parsed = BankAnswerSubmitSchema.safeParse(input);
  if (!parsed.success) throw new Error('请检查试卷、答案和作答时长后重新提交。');
  const request = parsed.data;
  const command = kind === 'objective' ? 'local_submit_generation_objective' : 'local_submit_generation_subjective';
  const receipt = answerEnvelope.safeParse(await invokeLocal(command, { language, request }));
  if (!receipt.success || receipt.data.language !== language || hashKey([receipt.data.request]) !== hashKey([request])) {
    return undefined;
  }
  return receipt.data.data;
}

export async function localGenerationObjective(language: Language, input: AnswerInput) {
  const result = BankObjectiveAnswerResultSchema.safeParse(await submitAnswer(language, input, 'objective'));
  if (result.success) {
    const data = result.data;
    if (data.questionId === input.questionId && data.submissionId === input.submissionId &&
        data.score === Number(data.isCorrect) && data.correctAnswer.trim() && data.explanation.trim()) return data;
  }
  throw new Error('本地判分回执与本次作答不符，请核对作答记录后重试。');
}

export async function localGenerationSubjective(language: Language, input: AnswerInput) {
  const result = BankSubjectiveAnswerResultSchema.safeParse(await submitAnswer(language, input, 'subjective'));
  if (result.success) {
    const data = result.data;
    const { status, score, isCorrect, grading, gradingError } = data;
    const consistent = status === 'GRADED'
      ? grading && gradingError === undefined && score === grading.score / grading.maxScore && isCorrect === (grading.score >= 80)
      : grading === undefined && score === undefined && isCorrect === undefined &&
        (status === 'GRADING_FAILED' || gradingError === undefined);
    if (consistent && data.questionId === input.questionId && data.submissionId === input.submissionId) return data;
  }
  throw new Error('本地主观题回执与本次作答不符，请核对作答记录后重试。');
}

export async function localGenerationAudio(
  language: Language, taskId: string, paperId: string, summary: GenerationAudioSummary,
) {
  const { materialId, mimeType, byteLength } = summary;
  if (!mimeType.toLowerCase().startsWith('audio/') || byteLength > 25 * 1024 * 1024 || byteLength < 1) {
    throw new Error('已保存的音频类型或大小异常。');
  }
  const result = await invokeLocal('local_generation_audio', {
    request: { language, taskId, paperId, materialId, mimeType, byteLength },
  });
  if (!(result instanceof ArrayBuffer) || result.byteLength !== byteLength) {
    throw new Error('本地音频长度与任务记录不符，请重新打开试卷。');
  }
  return { bytes: new Uint8Array(result), mimeType };
}
