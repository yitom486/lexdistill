import { GeneratedQuestionSchema } from '@lexdistill/protocol';
import { BusinessError, err, isOk, normalizeTrackLanguage, ok, type Result } from '@lexdistill/shared';
import { z } from 'zod';

export interface PracticeToolLike {
  execute(
    input: unknown,
    context: { userId: string; sessionId: string }
  ): Promise<Result<unknown, BusinessError>>;
}

const QuizOutput = z.object({
  summary: z.string(),
  questions: z.array(GeneratedQuestionSchema).min(1),
});

/** 两个传输入口复用同一出题命令。collect 负责写入题库和练习队列。 */
export async function generatePracticeQuiz(
  tool: PracticeToolLike | undefined,
  context: { userId: string; sessionId: string },
  options: { language: string | undefined; count: number; skillId?: string | undefined }
) {
  if (!tool) return err(new BusinessError('E_TOOL_NOT_FOUND', '出题工具未注册', 'AGENT_RUNTIME'));
  const result = await tool.execute({
    action: 'generate_quiz',
    count: options.count,
    language: normalizeTrackLanguage(options.language),
    skillIds: options.skillId ? [options.skillId] : undefined,
    collect: true,
  }, context);
  if (!isOk(result)) return err(result.error);
  const output = QuizOutput.safeParse(result.value);
  if (!output.success) {
    return err(new BusinessError('E_QUIZ_OUTPUT', '出题工具未返回有效题目', 'TOOL_EXECUTION'));
  }
  return ok(output.data);
}
