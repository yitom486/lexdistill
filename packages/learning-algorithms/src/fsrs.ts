import { createEmptyCard, fsrs, Rating, State, type Card, type Grade } from 'ts-fsrs';
import { FlashcardSchema, type CardReviewRating, type Flashcard } from '@lexdistill/protocol';
import { BusinessError, err, ok, type Result } from '@lexdistill/shared';
import type { ReviewScheduler, SchedulerOutput } from './contracts.js';

export type FsrsState = Flashcard['fsrs'];
export const FSRS_ALGORITHM_ID = 'fsrs';
export const FSRS_ALGORITHM_VERSION = '6.0.1';

const engine = fsrs({ request_retention: 0.9, enable_fuzz: false, enable_short_term: true });
const grades = {
  AGAIN: Rating.Again,
  HARD: Rating.Hard,
  GOOD: Rating.Good,
  EASY: Rating.Easy,
} satisfies Record<CardReviewRating, Grade>;
const states = {
  NEW: State.New,
  LEARNING: State.Learning,
  REVIEW: State.Review,
  RELEARNING: State.Relearning,
} satisfies Record<FsrsState['state'], State>;
const labels = {
  [State.New]: 'NEW',
  [State.Learning]: 'LEARNING',
  [State.Review]: 'REVIEW',
  [State.Relearning]: 'RELEARNING',
} satisfies Record<State, FsrsState['state']>;

function fromCard(card: Card): FsrsState {
  return FlashcardSchema.shape.fsrs.parse({
    state: labels[card.state],
    dueAt: card.due.toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    reps: card.reps,
    lapses: card.lapses,
    learningSteps: card.learning_steps,
    scheduledDays: card.scheduled_days,
    ...(card.last_review ? { lastReviewedAt: card.last_review.toISOString() } : {}),
  });
}

export function initFsrsState(now = new Date()): FsrsState {
  return fromCard(createEmptyCard(now));
}

function toCard(current: FsrsState, now: Date): Card {
  if (current.state === 'NEW') return createEmptyCard(now);
  const last = new Date(current.lastReviewedAt ?? '');
  const due = new Date(current.dueAt);
  if (
    !Number.isFinite(last.getTime()) ||
    !Number.isFinite(due.getTime()) ||
    last > now ||
    current.stability <= 0 ||
    current.difficulty < 1 ||
    current.difficulty > 10
  ) {
    throw new BusinessError(
      'E_INVALID_INPUT',
      '复习状态或上次复习时间无效，请核对卡片及系统时间。',
      'VALIDATION'
    );
  }
  return {
    state: states[current.state],
    due,
    last_review: last,
    stability: current.stability,
    difficulty: current.difficulty,
    reps: current.reps,
    lapses: current.lapses,
    learning_steps: current.learningSteps ?? 0,
    scheduled_days: current.scheduledDays ?? 0,
  };
}

export function scheduleNextReview(current: FsrsState, rating: CardReviewRating, now: Date): FsrsState {
  return fromCard(engine.next(toCard(current, now), now, grades[rating]).card);
}

const scheduler: ReviewScheduler<FsrsState, CardReviewRating> = {
  algorithmId: FSRS_ALGORITHM_ID,
  algorithmVersion: FSRS_ALGORITHM_VERSION,
  schedule({ algorithmId, algorithmVersion, state, rating, now }) {
    if (algorithmId !== FSRS_ALGORITHM_ID || algorithmVersion !== FSRS_ALGORITHM_VERSION) {
      return err(new BusinessError('E_ALGORITHM_VERSION', '复习算法版本不匹配。', 'VALIDATION'));
    }
    try {
      const outputState = scheduleNextReview(state, rating, now);
      return ok({
        algorithmId,
        algorithmVersion,
        state: outputState,
        trace: {
          algorithmId,
          algorithmVersion,
          inputState: state,
          rating,
          evaluatedAt: now.toISOString(),
          outputState,
        },
      });
    } catch (error) {
      return err(
        error instanceof BusinessError
          ? error
          : new BusinessError('E_INVALID_INPUT', '无法根据当前卡片状态安排复习。', 'VALIDATION')
      );
    }
  },
};

export interface FsrsReviewInput {
  state: FsrsState;
  rating: CardReviewRating;
  now: Date;
}

export function scheduleFsrsReview(
  input: FsrsReviewInput
): Result<SchedulerOutput<FsrsState>, BusinessError> {
  return scheduler.schedule({
    ...input,
    algorithmId: FSRS_ALGORITHM_ID,
    algorithmVersion: FSRS_ALGORITHM_VERSION,
  });
}

export { scheduler as fsrsScheduler };
