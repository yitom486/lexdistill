import { useRef } from 'react';
import { z } from 'zod';
import { TargetLanguageSchema, type VocabularyCollection } from '@lexdistill/protocol';
import { detectTauri } from '../platform/capabilities.js';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { localFullLookup, localImportDictionary, localInstallDictionary, usesLocalReview, localDictionaryLookup, localDictionaryPackages, localUpdateDictionarySource, type DictionarySourceEdit } from '../platform/local-review.js';
import { localCollectDictionaryEntry } from '../platform/local-vocabulary.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { generateId, logger } from '@lexdistill/shared';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

export type PitchLexiconItem = {
  id: string;
  kanji: string;
  kana: string;
  romaji: string;
  meaning: string;
  pitchType: string;
  pitchPattern: Array<'L' | 'H'>;
  moraList: string[];
  contrastPair?: {
    kanji: string;
    kana: string;
    pitchType: string;
    pitchPattern: Array<'L' | 'H'>;
    meaning: string;
  };
  tip: string;
};

export type DictionaryLookupResult = {
  entries: Array<{
    id: string;
    language: 'ja' | 'en' | 'ko';
    headword: string;
    reading?: string;
    romanization?: string;
    meanings: string[];
    pronunciation?: Record<string, unknown>;
    partOfSpeech?: string;
    sourceLabel: string;
    licenseNote: string;
    /** 活用形还原注记（直击中时无） */
    inflectionNote?: string;
    /** 词频（数字越小越常用；无词频数据时无） */
    frequency?: number;
    /** 按来源的词频行（值升序，最多 4 条；无数据时无） */
    frequencies?: Array<{ source: string; value: number }>;
  }>;
  externalLookup?: {
    provider: 'OJAD';
    url: string;
    opensExternally: true;
  };
};

const text = z.string().trim().min(1);
const manifest = z.object({
  id: text, language: TargetLanguageSchema, provider: text, version: text, sourceUrl: text,
  licenseName: text, licenseUrl: text, attribution: text, description: text,
  installMode: z.literal('on_demand'), installerReady: z.boolean(),
});
const sourceConfig = z.object({
  enabled: z.boolean(), priority: z.number().int().min(0).max(999),
});
const savedSource = sourceConfig.extend({ id: text }).strict();
const packageStatus = z.discriminatedUnion('installed', [
  manifest.extend({ installed: z.literal(false) }).strict(),
  manifest.extend({
    installed: z.literal(true), entryCount: z.number().int().nonnegative().safe(),
    installedAt: z.string().datetime({ offset: true }),
    ...sourceConfig.shape,
  }).strict(),
]);
const packageList = z.object({ packages: z.array(packageStatus) })
  .refine(({ packages }) => new Set(packages.map(pkg => pkg.id)).size === packages.length);

// Installation and custom upload responses can omit catalog-only fields.
export type DictionaryPackageInfo = Omit<z.infer<typeof manifest>, 'installerReady'> & {
  installed: boolean;
  installerReady?: boolean;
  entryCount?: number;
  installedAt?: string;
  enabled?: boolean;
  priority?: number;
};

export type DictionaryEntryCollection = VocabularyCollection;

const localLookup = z.object({
  language: TargetLanguageSchema, query: z.string(),
  kind: z.enum(['direct', 'inflection', 'fullText', 'none']),
  entries: z.array(z.object({
    id: text, language: TargetLanguageSchema, headword: text, reading: z.string().optional(),
    romanization: z.string().optional(), partOfSpeech: z.string().optional(),
    meanings: z.array(z.string()), sourceLabel: z.string(), licenseNote: z.string(),
    frequency: z.number().finite().optional(), inflectionNote: text.optional(),
    pronunciation: z.record(z.string(), z.unknown()).optional(),
    frequencies: z.array(z.object({ source: z.string(), value: z.number().finite() })).max(4).optional(),
  })).max(8 * 20),
}).refine(({ kind, entries }) => {
  if (kind === 'none') return entries.length === 0;
  // Only inflections can combine results from up to eight distinct forms.
  const restored = kind === 'inflection';
  return entries.length > 0 && (restored || entries.length <= 20)
    && entries.every(e => Boolean(e.inflectionNote) === restored);
});

export function useLocalDictionaryLookup(language: TrackLanguage, query: string) {
  return useQuery({
    queryKey: [...QUERY_KEYS.DICTIONARY, 'local-lookup', language, query],
    enabled: Boolean(query) && query.length <= 64,
    networkMode: 'always', retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false,
    queryFn: async () => {
      const result = localLookup.safeParse(await localDictionaryLookup(language, query));
      if (!result.success || result.data.language !== language || result.data.query !== query ||
        result.data.entries.some(entry => entry.language !== language) ||
        new Set(result.data.entries.map(entry => entry.id)).size !== result.data.entries.length) {
        throw new Error('词典回执与当前查询不符。');
      }
      return result.data;
    },
  });
}

async function gatewayPackages(): Promise<unknown> {
  const response = await fetch(`${GATEWAY_BASE_URL}/api/dictionary/packages`);
  if (!response.ok) throw new Error('暂时无法读取词典包状态。');
  return response.json();
}

/** 词典包由本机共享，不随当前学习档案或语种切换。 */
export function useDictionaryPackagesQuery(enabled = true) {
  const local = detectTauri();
  return useQuery({
    queryKey: [...QUERY_KEYS.DICTIONARY, 'packages', local ? 'desktop' : 'gateway'],
    enabled,
    queryFn: async () => {
      const result = packageList.safeParse(await (local ? localDictionaryPackages() : gatewayPackages()));
      if (!result.success || (local && !result.data.packages.length)) {
        throw new Error('词典包状态不完整，请重新读取。');
      }
      return result.data;
    },
    ...(local ? { networkMode: 'always' as const, retry: false, staleTime: 0, gcTime: 0 } : { staleTime: 30_000 }),
  });
}

/** 用户显式确认后才下载词典包；成功后使本地查询结果和包状态同步刷新。 */
const installReceipt = manifest.extend({
  licenseUrl: z.string(), installed: z.literal(true), entryCount: z.number().int().positive().safe(),
  installedAt: z.string().datetime({ offset: true }), ...sourceConfig.shape,
});

export function useInstallDictionaryPackageMutation() {
  const queryClient = useQueryClient();
  const local = detectTauri();
  return useMutation({
    networkMode: local ? 'always' : 'online',
    retry: false,
    mutationFn: async (packageId: string) => {
      if (local) {
        const result = installReceipt.safeParse(await localInstallDictionary(packageId));
        if (!result.success || result.data.id !== packageId) throw new Error('词典安装回执与请求不符，请刷新列表。');
        return result.data;
      }
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/dictionary/packages/${encodeURIComponent(packageId)}/install`,
        { method: 'POST' }
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(body?.error?.userMessage ?? '词典包安装失败，请检查网络后重试。');
      }
      return (await response.json()) as DictionaryPackageInfo;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DICTIONARY }),
  });
}

/**
 * 自备 Yomitan 词典包安装（bank v3 zip）：本地文件直传，或同机路径/直链。
 * 许可证由用户声明（网关如实标注“未验证”），大 zip 走本地路径避免上传 OOM。
 */
export function useInstallCustomDictionaryMutation() {
  const queryClient = useQueryClient();
  const local = detectTauri();
  return useMutation({
    networkMode: local ? 'always' : 'online',
    retry: false,
    mutationFn: async (
      vars:
        | { file: File; language: 'en' | 'ja' | 'ko' }
        | { filePath: string; language: 'en' | 'ja' | 'ko' }
        | { url: string; language: 'en' | 'ja' | 'ko' }
    ): Promise<DictionaryPackageInfo> => {
      const language = vars.language;
      if (local) {
        const result = installReceipt.safeParse(await localImportDictionary(vars));
        if (!result.success || !result.data.id.startsWith('yomitan-custom-') ||
          result.data.language !== language || result.data.licenseName !== '用户自备（未验证）') {
          throw new Error('自备词典安装回执与请求不符，请核对词典。');
        }
        return result.data;
      }
      const response = await ('file' in vars
        ? (async () => {
            const form = new FormData();
            form.append('file', vars.file, vars.file.name);
            form.append('language', language);
            return fetch(`${GATEWAY_BASE_URL}/api/dictionary/packages/custom`, {
              method: 'POST',
              body: form,
            });
          })()
        : fetch(`${GATEWAY_BASE_URL}/api/dictionary/packages/custom`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              language,
              ...('filePath' in vars ? { filePath: vars.filePath } : {}),
              ...('url' in vars ? { url: vars.url } : {}),
            }),
          }));
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(body?.error?.userMessage ?? '自备词典安装失败，请检查文件后重试。');
      }
      return (await response.json()) as DictionaryPackageInfo;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DICTIONARY }),
  });
}

/** 词典包配置（开关 / 排序权重），即时影响查词过滤与排序。 */
export function useUpdateDictionaryPackageMutation() {
  const queryClient = useQueryClient();
  const local = detectTauri();
  return useMutation({
    networkMode: local ? 'always' : 'online',
    retry: false,
    mutationFn: async (edit: DictionarySourceEdit) => {
      if (local) {
        const result = savedSource.safeParse(await localUpdateDictionarySource(edit));
        if (!result.success || result.data.id !== edit.id ||
          ('enabled' in edit ? result.data.enabled !== edit.enabled : result.data.priority !== edit.priority)) {
          throw new Error('词典设置回执与当前操作不符，请核对后重试。');
        }
        return result.data;
      }
      const body = 'enabled' in edit ? { enabled: edit.enabled } : { priority: edit.priority };
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/dictionary/packages/${encodeURIComponent(edit.id)}`,
        { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(payload?.error?.userMessage ?? '词典配置更新失败。');
      }
      return savedSource.parse(await response.json());
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DICTIONARY }),
    // A stale edit or lost receipt needs a fresh read, never an automatic second write.
    onError: async () => {
      if (!local) return;
      await Promise.all(['packages', 'local-lookup'].map(key =>
        queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.DICTIONARY, key] })));
    },
  });
}
export function useCollectDictionaryEntryMutation(language: TrackLanguage, userIdOverride?: string) {
  const profileUserId = useUserProfileStore(state => state.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  const pending = useRef<{ language: TrackLanguage; entryId: string; id: string } | null>(null);
  return useMutation({
    networkMode: local ? 'always' : 'online',
    retry: false,
    mutationFn: async (entryId: string): Promise<DictionaryEntryCollection> => {
      if (local) {
        // Keep the action ID until a valid receipt arrives, including manual retries.
        if (pending.current?.language !== language || pending.current.entryId !== entryId) {
          pending.current = { language, entryId, id: generateId('collect') };
        }
        const action = pending.current;
        const result = await localCollectDictionaryEntry(language, entryId, action.id);
        if (pending.current === action) pending.current = null;
        return result;
      }
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/vocabulary/${encodeURIComponent(userId)}/entries/${encodeURIComponent(entryId)}/collect`,
        { method: 'POST' }
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(body?.error?.userMessage ?? '暂时无法加入生词本，请稍后重试。');
      }
      return (await response.json()) as DictionaryEntryCollection;
    },
    onSuccess: () => {
      if (local) void queryClient.invalidateQueries({ queryKey: ['desktop', 'local-review', language] });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.CARDS });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.VOCABULARY });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN });
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.DICTIONARY, 'encountered'] });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.WORDLISTS });
    },
  });
}

/** 通用本地词典查询；日语未命中时由 Gateway 返回 OJAD 外链，前端不直接请求 OJAD。 */
export function useDictionaryLookupQuery(
  language: 'ja' | 'en' | 'ko',
  query: string,
  /** P3-1 阅读上下文（可选）：透传后 occurrence 带文档归属，无则旧语义。 */
  documentId?: string | undefined
) {
  const normalized = query.trim();
  const profileUserId = useUserProfileStore((s) => s.profile.userId || DEFAULT_USER_ID);
  const client = useQueryClient();
  const local = usesLocalReview(profileUserId);
  const doc = documentId?.trim() || null;
  const action = useRef<{ key: string; id: string } | null>(null);
  return useQuery<DictionaryLookupResult>({
    queryKey: [...QUERY_KEYS.DICTIONARY, language, normalized, doc, profileUserId, local],
    enabled: Boolean(normalized),
    ...(local ? { networkMode: 'always' as const, retry: false, refetchOnWindowFocus: false, gcTime: 0 } : {}),
    queryFn: async () => {
      if (local) {
        const key = JSON.stringify([profileUserId, language, normalized, doc]);
        if (action.current?.key !== key) action.current = { key, id: generateId('lookup') };
        const actionId = action.current.id;
        const raw = await localFullLookup({ language, query: normalized, documentId: doc, actionId });
        const result = localLookup.and(z.object({
          userId: z.literal(profileUserId), documentId: z.literal(doc), actionId: z.literal(actionId),
          externalLookup: z.object({
            provider: z.literal('OJAD'), opensExternally: z.literal(true),
            url: z.literal('https://www.gavo.t.u-tokyo.ac.jp/ojad/search/index/word:' + encodeURIComponent(normalized)),
          }).optional(),
        })).safeParse(raw);
        if (!result.success || result.data.language !== language || result.data.query !== normalized ||
            result.data.entries.some(e => e.language !== language) ||
            new Set(result.data.entries.map(e => e.id)).size !== result.data.entries.length ||
            Boolean(result.data.externalLookup) !== (language === 'ja' && !result.data.entries.length)) {
          throw new Error('查词回执与当前档案或查询不符。');
        }
        for (const group of ['history', 'encountered']) {
          void client.invalidateQueries({ queryKey: [...QUERY_KEYS.DICTIONARY, group, language, profileUserId] });
        }
        const { entries, externalLookup } = result.data;
        // IPC JSON omits absent optional properties.
        return { entries: entries as DictionaryLookupResult['entries'], ...(externalLookup ? { externalLookup } : {}) };
      }
      const params = new URLSearchParams({
        q: normalized,
        userId: profileUserId,
        ...(documentId ? { documentId, quote: normalized } : {}),
      });
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/dictionary/${language}?${params.toString()}`
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(body?.error?.userMessage ?? '暂时无法查询本地词典，请稍后重试。');
      }
      return (await response.json()) as DictionaryLookupResult;
    },
    staleTime: 1000 * 60 * 10,
  });
}

