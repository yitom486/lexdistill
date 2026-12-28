import { z } from 'zod';
import { LearningAnalysisReportSchema, LearningSuggestionSchema, type LearningAnalysisReport } from '@lexdistill/protocol';
import { desktopVocabularyReceipt, VocabularyCollectionSchema, VocabularyScopeSchema, DailyTaskProgressSchema, FlashcardSchema, LearnerProfileSchema, TargetLanguageSchema, UpdateLearnerProfileSchema, type LearnerProfile, type CardReviewRating, type DailyPickRequest, type VocabularyScope } from '@lexdistill/protocol';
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

export { invoke as invokeLocal };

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

export function localPracticeCollections(language: TrackLanguage) {
  return invoke('local_practice_collections', { language });
}

export function localPracticeItems(language: TrackLanguage, collectionId: string) {
  return invoke('local_practice_items', { language, collectionId });
}

export function localPracticeToCards(language: TrackLanguage, collectionId: string, itemIds: string[]) {
  return invoke('local_practice_to_cards', { language, collectionId, itemIds });
}

export async function localAddCards(language: TrackLanguage, cards: readonly { id: string }[]) {
  const result = z.object({
    userId: z.literal(DEFAULT_USER_ID), language: z.literal(language), ids: z.array(z.string().min(1)),
  }).safeParse(await invoke('local_add_cards', { language, cards }));
  if (!result.success || !cards.length || result.data.ids.length !== cards.length ||
      new Set(result.data.ids).size !== cards.length || result.data.ids.some((id, i) => id !== cards[i]?.id)) {
    throw new Error('加卡回执与本次提交不符，请刷新复习列表核对。');
  }
}

export async function localBackfillEncounters(language: TrackLanguage) {
  const result = z.object({
    userId: z.literal(DEFAULT_USER_ID), language: z.literal(language),
    terms: count.safe(), occurrences: count.safe(),
  }).safeParse(await invoke('local_backfill_encounters', { language }));
  if (!result.success || result.data.terms !== result.data.occurrences) {
    throw new Error('回填回执与当前档案或语种不符，请刷新后核对。');
  }
  return { terms: result.data.terms, occurrences: result.data.occurrences };
}

export function localPitchLexicon(query: string): Promise<unknown> {
  return invoke('local_pitch_lexicon', { query });
}

export function localDailyPick(request: DailyPickRequest): Promise<unknown> {
  return invoke('local_daily_pick', { request });
}

export function localChangeCardDraft(request: Record<string, unknown>): Promise<unknown> {
  return invoke('local_change_card_draft', { request });
}

export function localProposeCardDrafts(drafts: readonly object[]): Promise<unknown> {
  return invoke('local_propose_card_drafts', { drafts });
}

export function localCardDrafts(language: TrackLanguage): Promise<unknown> {
  return invoke('local_card_drafts', { language });
}

export function localVocabulary(language: TrackLanguage, scope: VocabularyScope): Promise<unknown> {
  return invoke('local_vocabulary', { language, scope });
}

export function localWordlists(language: TrackLanguage): Promise<unknown> {
  return invoke('local_wordlists', { language });
}

export function localFullLookup(request: {
  language: TrackLanguage; query: string; documentId: string | null; actionId: string;
}) {
  return invoke('local_full_lookup', { request });
}

export function localTermExamples(term: { language: TrackLanguage; headword: string; reading: string }) {
  return invoke('local_term_examples', { term });
}

export function localInstallDictionary(packageId: string) {
  return invoke('local_install_dictionary', { packageId });
}

export async function localImportDictionary(vars:
  | { file: File; language: TrackLanguage }
  | { filePath: string; language: TrackLanguage }
  | { url: string; language: TrackLanguage }
) {
  if ('file' in vars) {
    if (!vars.file.size || vars.file.size > 500 * 1024 * 1024) throw new Error('词典文件无效或超过 500 MB。');
    try {
      return await tauriInvoke('local_import_zip', new Uint8Array(await vars.file.arrayBuffer()), {
        headers: { 'x-dictionary-language': vars.language },
      });
    } catch (cause) {
      throw new Error(typeof cause === 'string' ? cause : '词典文件传输失败。');
    }
  }
  const source = 'url' in vars ? { url: vars.url } : { filePath: vars.filePath };
  return invoke('local_import_dictionary', { language: vars.language, source });
}

export function localDictionaryLookup(language: TrackLanguage, query: string): Promise<unknown> {
  return invoke('local_dictionary_lookup', { language, query });
}

export async function localCollectVocabulary(language: TrackLanguage, vocabularyId: string, scope: VocabularyScope) {
  const parsed = VocabularyScopeSchema.safeParse(scope);
  if (!parsed.success || !vocabularyId.trim()) throw new Error('请选择有效的词汇、教材和章节。');
  const result = desktopVocabularyReceipt(DEFAULT_USER_ID, vocabularyId, parsed.data, language).safeParse(await invoke('local_collect_vocabulary', {
    request: { language, vocabularyId, scope: parsed.data },
  }));
  if (result.success) return result.data;
  throw new Error('收藏回执与当前请求不符，请刷新词汇库确认。');
}

const collection = VocabularyCollectionSchema.extend({ entryId: z.string() });
export async function localCollectDictionaryEntry(language: TrackLanguage, entryId: string, requestId: string) {
  const result = collection.safeParse(await invoke('local_collect_dictionary_entry', {
    request: { language, entryId, requestId },
  }));
  if (result.success) {
    const { card, created } = result.data;
    // A previously collected synonym can keep the original source and an edited front.
    if (result.data.entryId === entryId && card.userId === DEFAULT_USER_ID && card.language === language &&
      card.type === 'VOCABULARY' && card.id.trim() && card.vocabularyId?.trim() && card.sourceEntryId?.trim() &&
      (!created || card.sourceEntryId === entryId) && Number.isFinite(Date.parse(card.fsrs.dueAt))) {
      return { card, created };
    }
  }
  throw new Error('收藏回执与当前请求不符，请核对后重试。');
}

const studied = z.object({
  userId: z.literal(DEFAULT_USER_ID), language: TargetLanguageSchema,
  cardId: z.string().min(1), studiedAt: z.string().datetime({ offset: true }),
});

export async function localMarkCardStudied(language: TrackLanguage, cardId: string) {
  const result = studied.safeParse(await invoke('local_mark_card_studied', { language, cardId }));
  if (!result.success || result.data.language !== language || result.data.cardId !== cardId) {
    throw new Error('讲透回执与当前请求不符，请核对后重试。');
  }
  return result.data;
}

export type DictionarySourceEdit = {
  id: string;
  expected: { enabled: boolean; priority: number };
} & ({ enabled: boolean } | { priority: number });

export function localUpdateDictionarySource(edit: DictionarySourceEdit): Promise<unknown> {
  return invoke('local_update_dictionary_source', { edit });
}

export function localDictionaryPackages(): Promise<unknown> {
  return invoke('local_dictionary_packages', {});
}

export function localDictionaryHistory(language: TrackLanguage, limit: number): Promise<unknown> {
  return invoke('local_dictionary_history', { language, limit });
}

export function localEncounteredTerms(language: TrackLanguage, limit: number): Promise<unknown> {
  return invoke('local_encountered_terms', { language, limit });
}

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

export function localSkillRadar(language: TrackLanguage): Promise<unknown> {
  return invoke('local_skill_radar', { language });
}

export function localRecordActivity(entry: {
  language: TrackLanguage;
  date: string;
  kind: 'quizzes' | 'cards';
  expectedCount: number;
} | {
  language: TrackLanguage;
  date: string;
  kind: 'listening';
  expectedMinutes: number;
  durationMs: number;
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
