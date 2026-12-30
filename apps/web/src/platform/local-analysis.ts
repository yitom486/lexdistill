import { z } from 'zod';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal as invoke } from './local-review.js';
import { LearningAnalysisReportSchema, LearningSuggestionSchema, type LearningAnalysisReport } from '@lexdistill/protocol';

const nonempty = z.string().trim().min(1);
const localReport = LearningAnalysisReportSchema.omit({ model: true, expiresAt: true }).extend({
  userId: z.literal(DEFAULT_USER_ID),
  source: z.literal('local-rules'),
  generatedAt: z.string().datetime(),
  summary: nonempty,
  suggestions: LearningSuggestionSchema.extend({
    title: nonempty, detail: nonempty, skillId: nonempty.optional(),
  }).strict().array().max(5),
}).strict();

export async function localLearningAnalysis(language: TrackLanguage): Promise<LearningAnalysisReport> {
  const parsed = localReport.safeParse(await invoke('local_learning_analysis', { language }));
  const prefix = language === 'ja' ? 'jp.' : language + '.';
  if (parsed.success && parsed.data.language === language &&
      parsed.data.suggestions.every(item => {
        if (item.kind !== 'WEAKNESS') return item.skillId === undefined;
        return item.skillId && (!/^(jp|en|ko)\./.test(item.skillId) || item.skillId.startsWith(prefix));
      })) return parsed.data;
  throw new Error('本地学习分析与当前档案或语种不符，请重新读取。');
}
