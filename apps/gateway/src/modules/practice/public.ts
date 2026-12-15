/** Stable application surface for practice capabilities used across Gateway layers. */
export { submitPracticeAttempt } from './domain/record-practice-attempt.js';
export type {
  PracticeSubmissionRepository,
  SubmitPracticeAttemptInput,
} from './domain/record-practice-attempt.js';
export {
  handleQuizGenerate,
  handleQuizGradeSubjective,
} from './websocket/quiz-handlers.js';
export type {
  PracticeQuizToolWebSocketDependencies,
} from './websocket/quiz-handlers.js';
