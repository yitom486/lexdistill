import type { TextbookPracticeRepository } from '@lexdistill/learner-core';
import { Hono } from 'hono';
import { BankGradeSubmitSchema } from '@lexdistill/protocol';
import { BusinessError, isOk } from '@lexdistill/shared';
import type { RouteDeps } from '../../../composition/gateway-deps.js';
import { formatBusinessErrorResponse } from '../../../errors/http-error-handler.js';
import { BankGrading, type RunningGrades } from '../application/bank-grading.js';
import { TextbookGrading } from '../application/textbook-grading.js';
import { SubmitExerciseGradeTool } from '../tools/submit-exercise-grade.js';

type Dependencies = RouteDeps<
  'readBankGradingContext' | 'settleBankSubjectiveGrade',
  TextbookPracticeRepository
>;

/** Explicit grading/retry is separate from saving an answer: no implicit model cost. */
export function createBankGradingRoutes(deps: Dependencies) {
  // One owner per submission even when the user changes runtime while grading.
  const running: RunningGrades = new Map();
  const gradingByRuntime = new Map<string, BankGrading>();
  return new Hono().post(
    '/api/generation/tasks/:userId/:taskId/papers/:paperId/answers/subjective/:submissionId/grade',
    async (c) => {
      try {
        const body = await c.req.json().catch(() => null);
        const parsed = BankGradeSubmitSchema.safeParse({
          ...(body as object),
          taskId: c.req.param('taskId'),
          paperId: c.req.param('paperId'),
          submissionId: c.req.param('submissionId'),
        });
        if (!parsed.success)
          throw new BusinessError(
            'E_INVALID_INPUT',
            '请提供有效的批改配置，不接受客户端分数或参考答案。',
            'VALIDATION'
          );
        const key = parsed.data.runtimeId ?? '';
        let grading = gradingByRuntime.get(key);
        if (!grading) {
          const tool = deps.server.toolRegistry.get('learning.submit_grade');
          if (!(tool instanceof SubmitExerciseGradeTool))
            throw new BusinessError(
              'E_GRADING_UNAVAILABLE',
              '批改服务尚未就绪，作答仍保留。',
              'AGENT_RUNTIME',
              true
            );
          const adapter = parsed.data.runtimeId
            ? deps.server.resolveAgentAdapter(parsed.data.runtimeId)
            : deps.server.agentAdapter;
          grading = new BankGrading({
            running,
            repo: deps.repo,
            adapterId: adapter.id,
            grading: new TextbookGrading({
              repo: deps.repo,
              adapter,
              tool,
              toolRegistry: deps.server.toolRegistry,
              telemetry: deps.server.telemetry,
            }),
          });
          gradingByRuntime.set(key, grading);
        }
        const result = await grading.grade(c.req.param('userId'), parsed.data);
        return isOk(result) ? c.json(result.value) : formatBusinessErrorResponse(c, result.error);
      } catch (cause) {
        return formatBusinessErrorResponse(c, cause, 'gradeBankSubmission');
      }
    }
  );
}
