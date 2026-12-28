import { z } from 'zod';
import {
  BankPaperSnapshotSchema,
  BankSubmissionListSchema,
  SettledBankGradeSchema,
  type BankGradeSubmit,
  type ExerciseGrade,
  QuizGradingResultSchema,
  type TargetLanguageCode,
  type QuizGradingResult,
} from '@lexdistill/protocol';
import { BusinessError, ok, err } from '@lexdistill/shared';
import type { Grader, WritingInput } from '../modules/practice/persistence/writing-receipts.js';
import { desktopOwner as userId } from './desktop-owner.js';

type Action =
  { step: 'claim' | 'release' | 'recover' } | ({ step: 'stage'; result: QuizGradingResult } & Grader);
type Writing = {
  kind: 'writing';
  requestId: string;
  language: TargetLanguageCode;
  input: WritingInput;
  action: Action;
};
type BankOutcome = Parameters<
  typeof import('../modules/practice/persistence/bank-grade.js').settleBankSubjectiveGrade
>[3];
type BankAction =
  | { step: 'read' }
  | {
      step: 'settle';
      revision: string;
      adapter: string;
      model: string;
      error?: string;
      grade?: ExerciseGrade;
    };
type Bank = Pick<BankGradeSubmit, 'taskId' | 'paperId' | 'submissionId'> & {
  kind: 'bank';
  action: BankAction;
};
const bankUnavailable = () =>
  new BusinessError('E_SETTLE_BANK_GRADE', '本机题库批改结果尚未核实，请保留原作答。', 'DATABASE', true);
export type GradingRequest = { operation: 'studyGrading'; userId: string; query: Writing | Bank };

const unavailable = () =>
  new BusinessError(
    'E_WRITING_UNCONFIRMED',
    '本机批改回执尚未确认，请保留原答案，稍后核对。',
    'AGENT_RUNTIME',
    true
  );
const invalid = () => new BusinessError('E_EVIDENCE_INVALID', '写作回执无法核验，未使用该记录。', 'DATABASE');
export function createDesktopGrading(send: (request: GradingRequest) => Promise<unknown>) {
  function writing(requestId: string, language: TargetLanguageCode, input: WritingInput) {
    async function run(action: Action) {
      const raw = await send({
        operation: 'studyGrading',
        userId,
        query: { kind: 'writing', requestId, language, input, action },
      });
      const error = z.object({ error: z.string() }).strict().safeParse(raw);
      if (error.success) {
        if (error.data.error === 'stale')
          throw new BusinessError(
            'E_WRITING_CONFLICT',
            '提交编号已绑定其他作答，请核对原题和答案。',
            'VALIDATION'
          );
        if (error.data.error === 'invalid') throw invalid();
        throw unavailable();
      }
      const reply = z
        .object({
          operation: z.literal('studyGrading'),
          userId: z.literal(userId),
          data: z
            .object({
              kind: z.literal('writing'),
              requestId: z.literal(requestId),
              language: z.literal(language),
              state: z.enum(['claimed', 'released', 'staged', 'absent', 'completed', 'pending']),
              result: QuizGradingResultSchema.strict().nullable(),
            })
            .strict(),
        })
        .strict()
        .safeParse(raw);
      if (!reply.success) throw unavailable();
      const { state, result } = reply.data.data;
      if (action.step === 'recover' && state === 'completed' && result) {
        if (
          result.questionId !== input.questionId ||
          result.userSubmission !== input.userSubmission ||
          !Number.isInteger(result.score) ||
          result.isCorrect !== result.score >= 80 ||
          result.mistakeRecorded === result.isCorrect
        )
          throw invalid();
        return result;
      }
      const expected = { claim: 'claimed', release: 'released', stage: 'staged', recover: 'absent' };
      if (result !== null || state !== expected[action.step]) throw unavailable();
      return null;
    }
    return {
      recover: () => run({ step: 'recover' }),
      claim: () => run({ step: 'claim' }),
      releaseFailed: () => run({ step: 'release' }),
      stage: (result: QuizGradingResult, grader: Grader) => run({ step: 'stage', result, ...grader }),
    };
  }

  async function bank(input: BankGradeSubmit, action: BankAction) {
    const { taskId, paperId, submissionId } = input;
    const raw = await send({
      operation: 'studyGrading',
      userId,
      query: { kind: 'bank', taskId, paperId, submissionId, action },
    });
    const failure = z
      .object({ error: z.enum(['missing', 'invalid', 'stale']) })
      .strict()
      .safeParse(raw);
    if (failure.success)
      throw new BusinessError(
        'E_SUBMISSION_NOT_FOUND',
        '作答与当前试卷或批改依据不符，请重新打开。',
        'VALIDATION'
      );
    const reply = z
      .object({
        operation: z.literal('studyGrading'),
        userId: z.literal(userId),
        data: z
          .object({
            kind: z.literal('bank'),
            taskId: z.literal(taskId),
            paperId: z.literal(paperId),
            submissionId: z.literal(submissionId),
            value: z.unknown(),
          })
          .strict(),
      })
      .strict()
      .safeParse(raw);
    if (!reply.success) throw bankUnavailable();
    return reply.data.data.value;
  }

  async function read(input: BankGradeSubmit) {
    const reply = z
      .object({
        submission: BankSubmissionListSchema.element,
        item: BankPaperSnapshotSchema,
        revision: z.string().regex(/^[0-9a-f]{64}$/),
        modelId: z.string().trim().min(1),
        paper: z.object({ paperId: z.literal(input.paperId), title: z.string() }).strict(),
      })
      .strict()
      .safeParse(await bank(input, { step: 'read' }));
    if (!reply.success) throw bankUnavailable();
    const { submission: s, item } = reply.data;
    if (
      s.submissionId !== input.submissionId ||
      s.paperId !== input.paperId ||
      s.taskId !== input.taskId ||
      s.questionId !== item.id ||
      s.answerType !== item.answer.type ||
      !['SHORT_ANSWER', 'TRANSLATION', 'WRITING'].includes(s.answerType) ||
      (s.status === 'GRADED' &&
        (s.grading === null || s.grading.score / 100 !== s.score || s.isCorrect !== s.grading.score >= 80))
    )
      throw bankUnavailable();
    return reply.data;
  }

  async function settle(input: BankGradeSubmit, outcome: BankOutcome, revision: string) {
    try {
      if (!outcome.adapter || !outcome.model) throw bankUnavailable();
      const parsed = SettledBankGradeSchema.safeParse(
        await bank(input, {
          ...outcome,
          step: 'settle',
          revision,
          adapter: outcome.adapter,
          model: outcome.model,
        })
      );
      if (!parsed.success || parsed.data.submissionId !== input.submissionId) throw bankUnavailable();
      return ok(parsed.data);
    } catch (cause) {
      return err(cause instanceof BusinessError ? cause : bankUnavailable());
    }
  }
  return { writing, read, settle };
}
