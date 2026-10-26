import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { logger } from '@lexdistill/shared';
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

export type DictionaryPackageInfo = {
  id: string;
  language: 'en' | 'ja' | 'ko';
  provider: string;
  version: string;
  sourceUrl: string;
  licenseName: string;
  licenseUrl: string;
  attribution: string;
  description: string;
  installMode: 'on_demand';
  installed: boolean;
  /** 安装器是否就绪（未就绪显示“即将推出”，不发起安装）。 */
  installerReady?: boolean;
  entryCount?: number;
  installedAt?: string;
  /** 用户开关（默认启用）；排序权重（越大越前）。 */
  enabled?: boolean;
  priority?: number;
};

export type DictionaryEntryCollection = {
  card: {
    id: string;
    userId: string;
    front: string;
    back: string;
    phonetic?: string;
    tags: string[];
  };
  created: boolean;
};

type DictionaryPackagesResponse = { packages: DictionaryPackageInfo[] };

/** 词典包只读取 Gateway 状态；不把大词典内容放入浏览器缓存。 */
export function useDictionaryPackagesQuery(enabled = true) {
  return useQuery<DictionaryPackagesResponse>({
    queryKey: [...QUERY_KEYS.DICTIONARY, 'packages'],
    enabled,
    queryFn: async () => {
      const response = await fetch(`${GATEWAY_BASE_URL}/api/dictionary/packages`);
      if (!response.ok) throw new Error('暂时无法读取词典包状态。');
      return (await response.json()) as DictionaryPackagesResponse;
    },
    staleTime: 1000 * 30,
  });
}

/** 用户显式确认后才下载词典包；成功后使本地查询结果和包状态同步刷新。 */
export function useInstallDictionaryPackageMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (packageId: string) => {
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
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.DICTIONARY, 'packages'] });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DICTIONARY });
    },
  });
}

/**
 * 自备 Yomitan 词典包安装（bank v3 zip）：本地文件直传，或同机路径/直链。
 * 许可证由用户声明（网关如实标注“未验证”），大 zip 走本地路径避免上传 OOM。
 */
export function useInstallCustomDictionaryMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      vars:
        | { file: File; language: 'en' | 'ja' | 'ko' }
        | { filePath: string; language: 'en' | 'ja' | 'ko' }
        | { url: string; language: 'en' | 'ja' | 'ko' }
    ): Promise<DictionaryPackageInfo> => {
      const language = vars.language;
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
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.DICTIONARY, 'packages'] });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DICTIONARY });
    },
  });
}

/** 词典包配置（开关 / 排序权重），即时影响查词过滤与排序。 */
export function useUpdateDictionaryPackageMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { packageId: string; enabled?: boolean; priority?: number }) => {
      const body: Record<string, boolean | number> = {};
      if (vars.enabled !== undefined) body['enabled'] = vars.enabled;
      if (vars.priority !== undefined) body['priority'] = vars.priority;
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/dictionary/packages/${encodeURIComponent(vars.packageId)}`,
        { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(payload?.error?.userMessage ?? '词典配置更新失败。');
      }
      return (await response.json()) as { id: string; enabled: boolean; priority: number };
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.DICTIONARY, 'packages'] });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DICTIONARY });
    },
  });
}
export function useCollectDictionaryEntryMutation(userIdOverride?: string) {
  const profileUserId = useUserProfileStore(state => state.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (entryId: string) => {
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
  return useQuery<DictionaryLookupResult>({
    queryKey: [...QUERY_KEYS.DICTIONARY, language, normalized, documentId ?? ''],
    enabled: Boolean(normalized),
    queryFn: async () => {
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

