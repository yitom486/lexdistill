import {
  type WsEnvelope,
  WsEventTypes,
} from '@lexdistill/protocol';
import {
  err,
  type Result,
  BusinessError,
  generateId,
  isOk,
  ok,
} from '@lexdistill/shared';
import { generatePracticeQuiz, type PracticeToolLike } from '../application/generate-practice-quiz.js';

export interface PracticeQuizToolWebSocketDependencies {
  toolRegistry: {
    get(name: string): PracticeToolLike | undefined;
  };
}

export async function handleQuizGenerate(
  deps: PracticeQuizToolWebSocketDependencies,
  envelope: WsEnvelope
): Promise<Result<WsEnvelope, BusinessError>> {
  const rawPayload = (envelope.payload ?? {}) as Record<string, unknown>;
  const userId =
    typeof rawPayload.userId === 'string' ? rawPayload.userId : 'student_web_01';
  const count = typeof rawPayload.count === 'number' ? rawPayload.count : 1;

  const result = await generatePracticeQuiz(
    deps.toolRegistry.get('learning.content'),
    { userId, sessionId: envelope.sessionId },
    {
      count,
      skillId: typeof rawPayload.weaknessSkillId === 'string' ? rawPayload.weaknessSkillId : undefined,
      language: typeof rawPayload.targetLanguage === 'string' ? rawPayload.targetLanguage : undefined,
    }
  );
  if (!isOk(result)) return err(result.error);
  const generatedOutput = {
    targetSkillId: rawPayload.weaknessSkillId ?? 'adaptive',
    targetSkillName: 'learning.content 自适应组卷',
    adaptationReason: result.value.summary,
    questions: result.value.questions,
  };

  return ok({
    version: '1.0',
    id: generateId('msg'),
    sessionId: envelope.sessionId,
    type: WsEventTypes.AGENT_TURN_COMPLETED,
    payload: generatedOutput,
    timestamp: Date.now(),
  });
}

export async function handleQuizGradeSubjective(
  deps: PracticeQuizToolWebSocketDependencies,
  envelope: WsEnvelope
): Promise<Result<WsEnvelope, BusinessError>> {
  const tool = deps.toolRegistry.get('quiz.gradeSubjective');
  if (!tool) {
    return err(new BusinessError('E_TOOL_NOT_FOUND', '主观题智能批改工具未注册', 'AGENT_RUNTIME'));
  }
  const gradePayload = (envelope.payload ?? {}) as { userId?: unknown };
  const toolRes = await tool.execute(envelope.payload, {
    userId: typeof gradePayload.userId === 'string' ? gradePayload.userId : 'student_web_01',
    sessionId: envelope.sessionId,
  });
  if (!isOk(toolRes)) return err(toolRes.error);

  return ok({
    version: '1.0',
    id: generateId('msg'),
    sessionId: envelope.sessionId,
    type: WsEventTypes.AGENT_TURN_COMPLETED,
    payload: toolRes.value,
    timestamp: Date.now(),
  });
}
