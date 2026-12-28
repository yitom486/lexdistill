import { z } from 'zod';
import { localWordlists, usesLocalReview } from '../platform/local-review.js';
import { useQuery } from '@tanstack/react-query';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { normalizeTrackLanguage, type TrackLanguage } from '../learning/learning-shell.js';

const text = z.string().min(1);
const wordSchema = z.object({
  entryId: text, headword: text, reading: z.string().optional(), meanings: z.array(z.string()),
  partOfSpeech: z.string().optional(), sourceLabel: z.string(), jlpt: text.optional(),
  collected: z.boolean(), studied: z.boolean(), cardId: text.optional(),
});
const groupSchema = z.object({ id: text, title: text, subtitle: z.string(), words: z.array(wordSchema) });

export type WordlistWord = z.infer<typeof wordSchema>;
export type WordlistGroup = z.infer<typeof groupSchema>;

async function readLocalWordlists(language: TrackLanguage): Promise<WordlistGroup[]> {
  const report = z.object({
    userId: z.literal(DEFAULT_USER_ID), language: z.literal(language), groups: z.array(groupSchema),
  }).safeParse(await localWordlists(language));
  const expected = language === 'ja' ? ['ja-kana-starter', 'ja-n5-core'] : [language + '-starter'];
  const seen = new Set<string>();
  if (report.success && report.data.groups.length === expected.length &&
    report.data.groups.every((group, i) => {
      const n5 = group.id === 'ja-n5-core';
      const prefix = n5 ? 'n5_ja_' : 'starter_' + language + '_';
      return group.id === expected[i] && group.words.every(word => {
        if (seen.has(word.entryId) || !word.entryId.startsWith(prefix)) return false;
        seen.add(word.entryId);
        return word.jlpt === (n5 ? 'N5' : undefined) && word.collected === !!word.cardId &&
          (!word.studied || word.collected);
      });
    })) return report.data.groups;
  throw new Error('本机单词表与当前档案或语种不符，或返回数据不完整。');
}

function toWord(row: Record<string, unknown>): WordlistWord {
  const meaningsRaw = Array.isArray(row.meanings) ? row.meanings : [];
  return {
    entryId: typeof row.entryId === 'string' ? row.entryId : '',
    headword: typeof row.headword === 'string' ? row.headword : '',
    ...(typeof row.reading === 'string' ? { reading: row.reading } : {}),
    meanings: meaningsRaw.map((m) => String(m)),
    ...(typeof row.partOfSpeech === 'string' ? { partOfSpeech: row.partOfSpeech } : {}),
    sourceLabel: typeof row.sourceLabel === 'string' ? row.sourceLabel : '',
    collected: row.collected === true,
    studied: row.studied === true,
    ...(typeof row.jlpt === 'string' ? { jlpt: row.jlpt } : {}),
  };
}

/** 零基础单词表（开箱词包 + N5 核心，含已收/已学透态；失败抛给 Query，UI 区分失败与成功空）。 */
export function useWordlistsQuery(userIdOverride?: string, langOverride?: string) {
  const profileUserId = useUserProfileStore(s => s.profile.userId);
  const profileLang = useUserProfileStore(s => s.profile.targetLanguage);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const targetLanguage = normalizeTrackLanguage(langOverride || profileLang);
  const local = usesLocalReview(userId);
  return useQuery<WordlistGroup[]>({
    queryKey: [...QUERY_KEYS.WORDLISTS, userId, targetLanguage, local ? 'local' : 'gateway'],
    networkMode: local ? 'always' : 'online',
    ...(local ? { retry: false } : {}),
    queryFn: async () => {
      if (local) return readLocalWordlists(targetLanguage);
      const url = `${GATEWAY_BASE_URL}/api/wordlists/${encodeURIComponent(userId)}?lang=${targetLanguage}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('暂时无法读取单词表。');
      const list = (await res.json()) as unknown;
      if (!Array.isArray(list)) throw new Error('单词表返回格式异常。');
      return (list as Array<Record<string, unknown>>).map((g) => ({
        id: typeof g.id === 'string' ? g.id : '',
        title: typeof g.title === 'string' ? g.title : '',
        subtitle: typeof g.subtitle === 'string' ? g.subtitle : '',
        words: Array.isArray(g.words)
          ? (g.words as Array<Record<string, unknown>>).map(toWord)
          : [],
      }));
    },
    staleTime: local ? 0 : 60_000,
  });
}
