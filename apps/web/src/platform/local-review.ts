import { z } from 'zod';
import { DailyTaskProgressSchema, FlashcardSchema, LearnerProfileSchema, TargetLanguageSchema, UpdateLearnerProfileSchema, type LearnerProfile, type CardReviewRating } from '@lexdistill/protocol';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { detectTauri } from './capabilities.js';
import { tauriInvoke } from './tauri-capabilities.js';

const count = z.number().int().nonnegative();
const pageSchema = z.object({
  total: count, dueCount: count, nextDueAtMs: z.number().int().nullable(),
  cards: z.array(FlashcardSchema),
});

export function usesLocalReview(userId: string) {
  return userId === DEFAULT_USER_ID && detectTauri();
}

async function invoke(cmd: string, args: Record<string, unknown>) {
  try {
    return await tauriInvoke(cmd, args);
  } catch (cause) {
    if (cause instanceof Error) throw cause;
    throw new Error(typeof cause === 'string' ? cause : '本地复习暂时不可用。');
  }
}

const snapshotSchema = z.object({
  profile: LearnerProfileSchema,
  dailyTask: DailyTaskProgressSchema.extend({ language: TargetLanguageSchema }),
});

export async function localProgress(language?: TrackLanguage) {
  return parseProgress(await invoke('local_learning_progress', { language: language ?? null }), language);
}

function parseProgress(raw: unknown, language?: TrackLanguage) {
  const result = snapshotSchema.safeParse(raw);
  if (result.success) {
    const { profile, dailyTask } = result.data;
    if (profile.userId === DEFAULT_USER_ID && dailyTask.userId === profile.userId &&
        (!language || language === profile.targetLanguage) && dailyTask.language === profile.targetLanguage &&
        dailyTask.dailyGoalCards === profile.dailyGoalCards && dailyTask.dailyGoalQuizzes === profile.dailyGoalQuizzes &&
        dailyTask.streakDays === profile.streakDays && dailyTask.activityDate === new Date().toISOString().slice(0, 10)) {
      return result.data;
    }
  }
  throw new Error('学习档案与今日进度不匹配，请重新读取。');
}

export interface ProfileBaseline {
  active: LearnerProfile;
  track: LearnerProfile;
}

export async function localSaveProfile({ active, track }: ProfileBaseline, updates: Partial<LearnerProfile>) {
  const parsed = UpdateLearnerProfileSchema.strict().safeParse(updates);
  if (!parsed.success) throw new Error('请检查昵称、目标分数、日期和每日目标。');
  const { targetLanguage, ...changes } = parsed.data;
  if (active.userId !== DEFAULT_USER_ID || track.userId !== DEFAULT_USER_ID || targetLanguage !== track.targetLanguage) {
    throw new Error('学习档案已切换，请重新打开设置。');
  }
  // The global name belongs to the opening snapshot, even if a different
  // language was fetched later. Never send counters or calculated levels.
  const expected = UpdateLearnerProfileSchema.parse({
    ...track, displayName: active.displayName, conversationGoal: track.conversationGoal ?? false,
  });
  const edit = { activeLanguage: active.targetLanguage, expected, changes };
  const saved = parseProgress(await invoke('local_save_profile', { edit }), targetLanguage);
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    const actual = saved.profile[key as keyof LearnerProfile];
    const wanted = key === 'conversationGoal' && saved.profile.studyGoal === 'DAILY_CONVERSATION'
      ? true : Array.isArray(value) ? [...new Set(value)] : value;
    if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
      throw new Error('保存回执与修改内容不匹配，请重新打开设置核对。');
    }
  }
  return saved;
}

export function localRecordActivity(entry: {
  language: TrackLanguage;
  date: string;
  kind: 'quizzes' | 'cards';
  expectedCount: number;
}): Promise<unknown> {
  return invoke('local_record_activity', { entry });
}

export function localActivityHistory(language: TrackLanguage, days: number): Promise<unknown> {
  return invoke('local_activity_history', { language, days });
}

export async function localCards(language: TrackLanguage, dueOnly: boolean) {
  const request = { language, dueOnly, limit: dueOnly ? 1 : 500, offset: 0 };
  const result = pageSchema.safeParse(await invoke('local_review_page', { request }));
  if (!result.success || result.data.dueCount > result.data.total ||
    result.data.cards.length !== Math.min(request.limit, dueOnly ? result.data.dueCount : result.data.total) ||
    result.data.cards.some(card => card.userId !== DEFAULT_USER_ID || card.language !== language)) {
    throw new Error('本地卡片数据不匹配，请重新读取。');
  }
  return result.data;
}

export async function localGrade(id: string, rating: CardReviewRating, expectedDueAt: string, expectedReps: number) {
  const review = { userId: DEFAULT_USER_ID, cardId: id, rating, expectedDueAt, expectedReps };
  const result = FlashcardSchema.shape.fsrs.safeParse(await invoke('local_review_grade', { review }));
  if (!result.success || result.data.reps !== expectedReps + 1) throw new Error('评分回执不匹配，请重新读取。');
  return result.data;
}
