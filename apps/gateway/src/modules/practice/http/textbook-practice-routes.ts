import type { TextbookPracticeRepository } from '@lexdistill/learner-core';
import { Hono } from 'hono';
import { z } from 'zod';
import { QuizGradingResultSchema, SubmitTextbookExerciseSchema } from '@lexdistill/protocol';
import { createMistakeEntry, summarizeTextbookGrowth } from '@lexdistill/learner-core';
import { BusinessError, inferLanguageFromSkillId, isOk, normalizeTrackLanguage } from '@lexdistill/shared';
import type { RouteDeps } from '../../../composition/gateway-deps.js';
import { formatBusinessErrorResponse } from '../../../errors/http-error-handler.js';
import { TextbookGrading } from '../application/textbook-grading.js';
import { SubmitExerciseGradeTool } from '../tools/submit-exercise-grade.js';

type Dependencies = RouteDeps<'getLearnerProfile' | 'writingReceipts', TextbookPracticeRepository>;

const GradeSubjectiveRequestSchema = z.object({
  requestId: z.string().uuid().optional(),
  questionId: z.string().min(1),
  prompt: z.string().trim().min(1),
  standardAnswer: z.string().default(''),
  userSubmission: z.string().trim().min(1).max(20_000),
  testedSkillId: z.string().min(1).default('general'),
  contextSentence: z.string().optional(),
  language: z.enum(['ja', 'en', 'ko']).optional(),
  runtimeId: z.string().trim().min(1).max(60).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  effort: z.string().max(32).optional(),
}).strict();

async function resolveSubjectiveLanguage(
  deps: Dependencies,
  userId: string,
  explicitLanguage: 'ja' | 'en' | 'ko' | undefined,
  skillId: string
): Promise<'ja' | 'en' | 'ko'> {
  if (explicitLanguage) return explicitLanguage;
  if (/^(jp|ja|en|ko)[.:_-]/i.test(skillId)) {
    return inferLanguageFromSkillId(skillId);
  }
  const profileRes = await deps.repo.getLearnerProfile(userId);
  return isOk(profileRes) ? normalizeTrackLanguage(profileRes.value.targetLanguage) : 'ja';
}

export function createTextbookPracticeRoutes(deps: Dependencies) {
  // 按运行时缓存批改服务（running 去重表随实例，跨运行时互不干扰）。
  // 无 runtimeId 走 server 默认适配器（产品为 codex-native 池实例；测试可注入）。
  const gradingByRuntime = new Map<string, TextbookGrading>();
  const gradingFor = (runtimeId: string | undefined): TextbookGrading | undefined => {
    const key = runtimeId ?? '';
    const cached = gradingByRuntime.get(key);
    if (cached) return cached;
    const tool = deps.server.toolRegistry.get('learning.submit_grade');
    if (!(tool instanceof SubmitExerciseGradeTool)) return undefined;
    const grading = new TextbookGrading({
      repo: deps.repo,
      adapter: runtimeId ? deps.server.resolveAgentAdapter(runtimeId) : deps.server.agentAdapter,
      tool,
      toolRegistry: deps.server.toolRegistry,
      telemetry: deps.server.telemetry,
    });
    gradingByRuntime.set(key, grading);
    return grading;
  };
  const submission = async (userId: string, body: unknown, action: 'grade' | 'verify') => {
    const parsed = GradeSubjectiveRequestSchema.safeParse(body);
    if (!parsed.success || (action === 'verify' && !parsed.data.requestId)) {
      throw new BusinessError('E_INVALID_INPUT', '提交编号、内容或题干信息不完整', 'VALIDATION');
    }
    const input = parsed.data;
    const language = await resolveSubjectiveLanguage(deps, userId, input.language, input.testedSkillId);
    const requestId = input.requestId ?? crypto.randomUUID();
    const receipt = deps.repo.writingReceipts.forSubmission(userId, requestId, language, input);
    const recover = () => receipt.recover(result => createMistakeEntry(userId, {
      id: result.questionId, type: 'TRANSLATION', prompt: input.prompt,
      content: input.contextSentence ?? input.prompt, correctAnswer: result.correctAnswer,
      explanation: result.explanation, testedSkillId: input.testedSkillId, difficultyTier: 3,
    }, result.userSubmission, result));
    return { input, language, requestId, receipt, recover };
  };
  return new Hono()
    .post('/api/textbook-practice/:userId/submit', async c => {
      try {
        const parsed = SubmitTextbookExerciseSchema.safeParse(await c.req.json());
        if (!parsed.success) return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_INPUT', '提交内容不完整或题目格式不正确', 'VALIDATION'));
        const grading = gradingFor(parsed.data.runtimeId);
        if (!grading) return formatBusinessErrorResponse(c, new BusinessError('E_GRADING_UNAVAILABLE', '批改服务尚未就绪，请稍后重试', 'AGENT_RUNTIME', true));
        const result = await grading.submit(c.req.param('userId'), parsed.data);
        return result.ok ? c.json(result.value) : formatBusinessErrorResponse(c, result.error);
      } catch (cause) { return formatBusinessErrorResponse(c, cause, 'submitTextbookExercise'); }
    })
    // A distinct route ensures a verification request cannot fall through to model execution.
    .post('/api/practice/:userId/grade-subjective/receipt', async c => {
      try {
        const { requestId, recover } = await submission(c.req.param('userId'), await c.req.json(), 'verify');
        const saved = await recover();
        return saved ? c.json({ ...saved, requestId }) : c.json({ status: 'absent' as const, requestId });
      } catch (cause) { return formatBusinessErrorResponse(c, cause, 'verifySubjectivePractice'); }
    })
    .post('/api/practice/:userId/grade-subjective', async c => {
      try {
        const userId = c.req.param('userId');
        const { input, language, requestId, receipt, recover } = await submission(userId, await c.req.json(), 'grade');
        const saved = await recover();
        if (saved) return c.json({ ...saved, requestId });

        const { model } = input;
        if (!model) {
          return formatBusinessErrorResponse(
            c,
            new BusinessError('E_GRADING_MODEL_REQUIRED', '请先选择批改模型，答案已经保留', 'VALIDATION', true)
          );
        }

        const skillPrefix = /^(jp|ja|en|ko)[.:_-]/i.exec(input.testedSkillId)?.[1];
        // Legacy requests may recover by their original profile-derived fingerprint above.
        // New evidence requires a language on the item itself.
        if ((!input.language && !skillPrefix) || !input.testedSkillId.trim() || input.testedSkillId.length > 256 ||
            input.testedSkillId.includes('\0') ||
            (skillPrefix && normalizeTrackLanguage(skillPrefix) !== language)) {
          throw new BusinessError('E_WRITING_SKILL', '请核对写作题目的语种和考点。', 'VALIDATION');
        }
        const grading = gradingFor(input.runtimeId);
        if (!grading) {
          return formatBusinessErrorResponse(c, new BusinessError('E_GRADING_UNAVAILABLE', '批改服务尚未就绪，请稍后重试', 'AGENT_RUNTIME', true));
        }
        const trimmedStd = input.standardAnswer.trim();
        const trimmedUser = input.userSubmission.trim();
        await receipt.claim();
        const attemptResult = await grading.submit(userId, {
          requestId: crypto.randomUUID(),
          answer: trimmedUser,
          ...(input.runtimeId ? { runtimeId: input.runtimeId } : {}),
          model,
          ...(input.effort ? { effort: input.effort } : {}),
          preview: {
            documentId: 'subjective-drill',
            chapterId: input.testedSkillId || 'general',
            chapterTitle: '专项主观写作',
            language,
            rubricVersion: 'textbook-grade-v1',
            knowledge: [],
            exercise: {
              id: input.questionId,
              type: 'WRITING',
              prompt: input.prompt,
              ...(trimmedStd ? { answer: trimmedStd } : {}),
              source: 'AI',
              difficultyTier: 3,
              difficultyReason: null,
            },
          },
        });
        if (!attemptResult.ok) {
          await receipt.releaseFailed();
          return formatBusinessErrorResponse(c, attemptResult.error);
        }

        const grade = attemptResult.value.grading;
        if (!grade) {
          await receipt.releaseFailed();
          return formatBusinessErrorResponse(
            c,
            new BusinessError('E_GRADING_RESULT_MISSING', '模型没有返回有效批改结果，答案已保留', 'AGENT_RUNTIME', true)
          );
        }

        const score = Math.round(grade.score);
        const isCorrect = score >= 80;
        const mistakeRecorded = !isCorrect;
        const mapped = QuizGradingResultSchema.parse({
          questionId: input.questionId,
          isCorrect,
          score,
          correctAnswer: trimmedStd || (grade.revisedAnswer ?? ''),
          userSubmission: trimmedUser,
          explanation: grade.feedback,
          ...(grade.revisedAnswer || grade.suggestions[0]
            ? { refinementSuggestion: grade.revisedAnswer ?? grade.suggestions[0] }
            : {}),
          ...(grade.suggestions.length > 0 ? { followUpTip: grade.suggestions.join('；') } : {}),
          mistakeRecorded,
        });

        const { gradedAt, rubricVersion, model: modelId, status } = attemptResult.value;
        if (!gradedAt || status !== 'GRADED' || modelId !== model || rubricVersion !== 'textbook-grade-v1') {
          throw new BusinessError('E_WRITING_UNCONFIRMED', '批改来源无法核验，请保留原答案。', 'AGENT_RUNTIME');
        }
        await receipt.stage(mapped, { skillId: input.testedSkillId, modelId, gradedAt, rubricVersion });
        const confirmed = await recover();
        if (!confirmed) throw new BusinessError('E_WRITING_RECEIPT_MISSING', '批改结果未确认，请核对。', 'DATABASE');
        return c.json({ ...confirmed, requestId });
      } catch (cause) { return formatBusinessErrorResponse(c, cause, 'gradeSubjectivePractice'); }
    })
    .get('/api/textbook-practice/:userId/history', async c => {
      try {
        const documentId = c.req.query('documentId'), chapterId = c.req.query('chapterId');
        if (!documentId || !chapterId) return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_INPUT', '请指定教材和章节', 'VALIDATION'));
        const result = await deps.repo.textbookExerciseHistory(c.req.param('userId'), documentId, chapterId);
        return result.ok ? c.json(result.value) : formatBusinessErrorResponse(c, result.error);
      } catch (cause) { return formatBusinessErrorResponse(c, cause, 'textbookExerciseHistory'); }
    })
    .get('/api/textbook-practice/:userId/growth', async c => {
      try {
        const documentId = c.req.query('documentId'), chapterId = c.req.query('chapterId');
        if (!documentId || !chapterId) return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_INPUT', '请指定教材和章节', 'VALIDATION'));
        const result = await deps.repo.textbookExerciseHistory(c.req.param('userId'), documentId, chapterId);
        return result.ok ? c.json({ history: result.value, summary: summarizeTextbookGrowth(result.value) }) : formatBusinessErrorResponse(c, result.error);
      } catch (cause) { return formatBusinessErrorResponse(c, cause, 'textbookExerciseGrowth'); }
    });
}
