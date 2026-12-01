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
import type { PracticeSubmissionRepository } from '../application/submit-practice-attempt.js';
import { submitPracticeAttempt } from '../application/submit-practice-attempt.js';

export interface PracticeQuizSubmitWebSocketDependencies {
  learnerRepo: PracticeSubmissionRepository;
}

/** Record a submitted practice answer and return the established WS completion envelope. */
export async function handleQuizSubmit(
  deps: PracticeQuizSubmitWebSocketDependencies,
  envelope: WsEnvelope
): Promise<Result<WsEnvelope, BusinessError>> {
  const payload = envelope.payload as {
    userId: string;
    questionId: string;
    userAnswer: string;
    isCorrect: boolean;
    score: number;
    timeSpentMs: number;
    testedSkillId: string;
    questionContent?: string;
    correctAnswer?: string;
    explanation?: string;
  };

  const submitRes = await submitPracticeAttempt(deps.learnerRepo, payload);
  if (!isOk(submitRes)) return err(submitRes.error);

  return ok({
    version: '1.0',
    id: generateId('msg'),
    sessionId: envelope.sessionId,
    type: WsEventTypes.AGENT_TURN_COMPLETED,
    payload: {
      status: 'RECORDED',
      questionId: payload.questionId,
      isCorrect: payload.isCorrect,
      persistedToDb: true,
    },
    timestamp: Date.now(),
  });
}
