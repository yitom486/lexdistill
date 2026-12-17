import type { TrackLanguage } from '../learning/learning-shell.js';
import { createStore } from 'zustand/vanilla';
import { createJSONStorage, persist } from 'zustand/middleware';
import { AssessmentModelSchema, QuizGradingResultSchema, type AssessmentModel, type QuizGradingResult } from '@lexdistill/protocol';
import { isWritingPrompt, type WritingPromptItem } from '../queries/reading-news-queries.js';

export type WritingItem = {
  prompt: WritingPromptItem;
  text: string;
  requestId?: string;
  requestModel?: AssessmentModel;
  result?: QuizGradingResult;
};
type WritingSession = { items: WritingItem[]; index: number };

export type WritingEntry = 'studio' | 'quiz';
export function writingScope(userId: string, track: TrackLanguage, entry: WritingEntry) {
  return JSON.stringify([userId, track, entry]);
}

export function writingDraft({ items, index }: WritingSession) {
  const unfinished = (item: WritingItem) => !item.result && !!item.text.trim();
  const current = items[index];
  const pending = items.findIndex(item => unfinished(item) && !!item.requestId);
  const target = current && unfinished(current) ? index : pending >= 0 ? pending : items.findIndex(unfinished);
  const item = items[target];
  return item && { index: target, total: items.length, unconfirmed: !!item.requestId };
}

function restore(value: unknown): WritingSession {
  const { items, index } = value as WritingSession;
  if (!Array.isArray(items) || !Number.isInteger(index) || index < 0 || index >= items.length ||
      !items.every(item => isWritingPrompt(item?.prompt) && typeof item.text === 'string'
        && (!item.requestId || typeof item.requestId === 'string')
        && (item.requestModel === undefined || (item.requestId && AssessmentModelSchema.safeParse(item.requestModel).success))
        && (!item.result || (item.requestId && QuizGradingResultSchema.safeParse(item.result).success
          && item.result.questionId === item.prompt.id && item.result.userSubmission === item.text.trim())))) {
    throw new Error('写作草稿格式异常');
  }
  return { items, index };
}

// 每个学员、语种、入口只保留当前题组。未确认的请求不在恢复时自动发送。
export function createWritingSession(scope: string, resume = false) {
  return createStore<WritingSession>()(persist(
    () => ({ items: [] as WritingItem[], index: 0 }),
    {
      name: 'lexdistill-writing:' + scope,
      storage: createJSONStorage(() => window.localStorage),
      merge: (saved, current) => {
        if (saved === undefined) return current;
        const session = restore(saved);
        const draft = resume && writingDraft(session);
        return draft ? { ...session, index: draft.index } : session;
      },
    },
  ));
}
export type WritingStore = ReturnType<typeof createWritingSession>;
