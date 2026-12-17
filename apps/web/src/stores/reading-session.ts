import { createStore } from 'zustand/vanilla';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { ReadingPassageSet } from '@lexdistill/protocol';

export type ReadingOrigin = Extract<ReadingPassageSet['origin'], 'ai' | 'news'>;
export type ReadingPosition = { origin: ReadingOrigin } & Record<ReadingOrigin, string | null>;

function restorePosition(saved: unknown, initial: ReadingPosition): ReadingPosition {
  if (!saved || typeof saved !== 'object') return initial;
  return {
    origin: 'origin' in saved && saved.origin === 'news' ? 'news' : 'ai',
    ai: 'ai' in saved && typeof saved.ai === 'string' ? saved.ai : null,
    news: 'news' in saved && typeof saved.news === 'string' ? saved.news : null,
  };
}

export function createReadingPosition(userId: string, language: ReadingPassageSet['language']) {
  return createStore<ReadingPosition>()(persist(
    () => ({ origin: 'ai', ai: null, news: null }),
    {
      name: 'lexdistill-reading-position:' + JSON.stringify([userId, language]),
      storage: createJSONStorage(() => window.localStorage),
      merge: restorePosition,
    },
  ));
}

export type ReadingRound = {
  round: number;
  stepIndex: number;
  selected: string | null;
  submitted: boolean;
  answers: string[];
  awaiting: boolean;
};

export function initialReadingRound(round: number): ReadingRound {
  return { round, stepIndex: 0, selected: null, submitted: false, answers: [], awaiting: false };
}

function restoreRound(value: unknown, set: ReadingPassageSet, empty: ReadingRound) {
  const saved = value as ReadingRound;
  const questions = set.questions;
  const valid = (choice: string, i: number) => questions[i]?.options.some(option => option.key === choice);
  if (saved?.round !== empty.round || !Number.isInteger(saved.stepIndex) || !questions[saved.stepIndex] ||
      !Array.isArray(saved.answers) || saved.answers.length < saved.stepIndex || !saved.answers.every(valid) ||
      (saved.selected !== null && !valid(saved.selected, saved.stepIndex)) ||
      typeof saved.submitted !== 'boolean' || typeof saved.awaiting !== 'boolean' ||
      (saved.submitted && saved.answers[saved.stepIndex] !== saved.selected) ||
      (saved.awaiting && (!saved.submitted || saved.stepIndex !== questions.length - 1 || saved.answers.length !== questions.length))) {
    return empty;
  }
  return saved;
}

export function readingScope(userId: string, origin: ReadingOrigin, language: ReadingPassageSet['language'], id?: string) {
  return JSON.stringify([userId, origin, language, id]);
}

const roundKey = (scope: string) => 'lexdistill-reading:' + scope;

// 首页先检查有无本机作答。只有确实存在时才读取网关列表，沿用做题页的校验。
export function hasReadingDraft(scope: string) {
  try {
    return createJSONStorage(() => window.localStorage)?.getItem(roundKey(scope)) != null;
  } catch {
    return false;
  }
}

export function createReadingRound(scope: string, set: ReadingPassageSet | undefined) {
  return createStore<ReadingRound>()(persist(
    () => initialReadingRound((set?.lastAttempt?.round ?? 0) + 1), {
      name: roundKey(scope),
      storage: createJSONStorage(() => window.localStorage),
      merge: (saved, empty) => set && saved ? restoreRound(saved, set, empty) : empty,
    },
  ));
}
