import type { BusinessError, Result } from '@lexdistill/shared';
import type { CardReviewRating, Flashcard } from '@lexdistill/protocol';
import {
  countDueCards,
  getDueCards,
  getFlashcard,
  saveCard,
  markCardStudied,
} from '../../modules/review/persistence/cards.js';
import { commitReviewOutcome } from '../../modules/review/persistence/review-outcome.js';
import type { RepoDeps } from '../persistence/repo-context.js';

export function createReviewRepository(deps: RepoDeps) {
  return {
    getFlashcard: getFlashcard.bind(undefined, deps),
    countDueCards: countDueCards.bind(undefined, deps),
    getDueCards: getDueCards.bind(undefined, deps),
    saveCard: saveCard.bind(undefined, deps),
    markCardStudied: markCardStudied.bind(undefined, deps),
    commitReviewOutcome: commitReviewOutcome.bind(undefined, deps),
  };
}

export type NativeReview = (input: {
  userId: string; cardId: string; rating: CardReviewRating; expectedDueAt: string; expectedReps: number;
}) => Promise<Result<Flashcard['fsrs'], BusinessError>>;

export type ReviewRepository = ReturnType<typeof createReviewRepository> & { nativeReview?: NativeReview };
