import { createStore } from 'zustand/vanilla';
import { createJSONStorage, persist } from 'zustand/middleware';
import { QuizGradingResultSchema, type QuizGradingResult } from '@lexdistill/protocol';
import { isWritingPrompt, type WritingPromptItem } from '../queries/reading-news-queries.js';

export type WritingItem = {
  prompt: WritingPromptItem;
  text: string;
  requestId?: string;
  result?: QuizGradingResult;
};
type WritingSession = { items: WritingItem[]; index: number };

function restore(value: unknown): WritingSession {
  const { items, index } = value as WritingSession;
  if (!Array.isArray(items) || !Number.isInteger(index) || index < 0 || index >= items.length ||
      !items.every(item => isWritingPrompt(item?.prompt) && typeof item.text === 'string'
        && (!item.requestId || typeof item.requestId === 'string')
        && (!item.result || (item.requestId && QuizGradingResultSchema.safeParse(item.result).success
          && item.result.questionId === item.prompt.id && item.result.userSubmission === item.text.trim())))) {
    throw new Error('写作草稿格式异常');
  }
  return { items, index };
}

// 每个学员、语种、入口只保留当前题组。未确认的请求不在恢复时自动发送。
export function createWritingSession(scope: string) {
  return createStore<WritingSession>()(persist(
    () => ({ items: [] as WritingItem[], index: 0 }),
    {
      name: 'lexdistill-writing:' + scope,
      storage: createJSONStorage(() => window.localStorage),
      merge: (saved, current) => saved === undefined ? current : restore(saved),
    },
  ));
}
export type WritingStore = ReturnType<typeof createWritingSession>;
