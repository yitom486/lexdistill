import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

import type { AnkiCardFormat, CardSourceEntry } from '@lexdistill/flashcards/render';
import { localAnkiStatus, localPushAnki, localSaveAnkiSettings } from '../platform/anki.js';
import { localAnalyzeApkg, localCancelApkgImport, localExportApkg, localImportApkg } from '../platform/apkg.js';
import { usesLocalReview } from '../platform/local-review.js';
import { detectTauri } from '../platform/capabilities.js';
import { localCardFormats, localSaveCardFormat, localResetCardFormat, localPreviewCard } from '../platform/card-formats.js';

export type AnkiCardFormatInfo = AnkiCardFormat;
export type CardPreviewEntry = CardSourceEntry;

const formatsKey = (local: boolean) => [...QUERY_KEYS.DICTIONARY, 'card-formats', local] as const;
const localOptions = { networkMode: 'always', retry: false } as const;

export interface CardPreviewResult {
  format: AnkiCardFormatInfo;
  rendered: { fields: Record<string, string>; frontHtml: string; backHtml: string };
  issues: string[];
}

/** 卡片模板列表（含内置懒播种）。 */
export function useCardFormatsQuery(enabled = true) {
  const local = detectTauri();
  return useQuery<{ formats: AnkiCardFormatInfo[] }>({
    queryKey: formatsKey(local),
    ...(local ? localOptions : {}),
    enabled,
    queryFn: async () => {
      if (local) return localCardFormats();
      const response = await fetch(`${GATEWAY_BASE_URL}/api/flashcards/formats`);
      if (!response.ok) throw new Error('暂时无法读取卡片模板。');
      return (await response.json()) as { formats: AnkiCardFormatInfo[] };
    },
    staleTime: 1000 * 60,
  });
}

function cacheReturnedCardFormat(queryClient: ReturnType<typeof useQueryClient>, format: AnkiCardFormatInfo, local: boolean) {
  queryClient.setQueryData<{ formats: AnkiCardFormatInfo[] }>(formatsKey(local), (old) => ({
    formats: old?.formats.some((item) => item.id === format.id)
      ? old.formats.map((item) => item.id === format.id ? format : item)
      : [...(old?.formats ?? []), format],
  }));
  void queryClient.invalidateQueries({ queryKey: formatsKey(local) });
}
/** 保存模板（新建或覆盖；模板校验不通过时抛中文错）。 */
export function useSaveCardFormatMutation() {
  const queryClient = useQueryClient();
  const local = detectTauri();
  return useMutation({
    ...(local ? localOptions : {}),
    mutationFn: async (format: AnkiCardFormatInfo) => {
      if (local) return localSaveCardFormat(format);
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/flashcards/formats/${encodeURIComponent(format.id)}`,
        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(format) }
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(payload?.error?.userMessage ?? '模板保存失败。');
      }
      return (await response.json()) as { format: AnkiCardFormatInfo };
    },
    onSuccess: ({ format }) => cacheReturnedCardFormat(queryClient, format, local),
  });
}

/** 恢复内置版本（仅内置 id）。 */
export function useResetCardFormatMutation() {
  const queryClient = useQueryClient();
  const local = detectTauri();
  return useMutation({
    ...(local ? localOptions : {}),
    mutationFn: async (selected: AnkiCardFormatInfo) => {
      const formatId = selected.id;
      if (local) return localResetCardFormat(formatId, selected.templateVersion);
      const response = await fetch(
        `${GATEWAY_BASE_URL}/api/flashcards/formats/${encodeURIComponent(formatId)}/reset`,
        { method: 'POST' }
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(payload?.error?.userMessage ?? '恢复内置模板失败。');
      }
      return (await response.json()) as { format: AnkiCardFormatInfo };
    },
    onSuccess: ({ format }) => cacheReturnedCardFormat(queryClient, format, local),
  });
}

/** 预览渲染（草稿只渲染不入库；与工作台防抖调用）。 */
export function usePreviewCardMutation() {
  const local = detectTauri();
  return useMutation({
    ...(local ? localOptions : {}),
    mutationFn: async (payload: {
      formatId?: string;
      inlineFormat?: AnkiCardFormatInfo;
      entry: CardPreviewEntry;
    }) => {
      if (local) return localPreviewCard(payload);
      const response = await fetch(`${GATEWAY_BASE_URL}/api/flashcards/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(data?.error?.userMessage ?? '预览渲染失败。');
      }
      return (await response.json()) as CardPreviewResult;
    },
  });
}

/** AnkiConnect 状态（开关 + 端点 + 本机 Anki 探测；默认关闭）。 */
export interface AnkiPushStatus {
  enabled: boolean;
  endpoint: string;
  connected: boolean;
  ankiVersion: number | null;
}

/** 推送结果（noteId 为 Anki 侧笔记 id；无 TTS 凭证时音频留空并明说）。 */
export interface AnkiPushResult {
  noteId: number;
  deckName: string;
  modelName: string;
  formatId: string;
  audioStored: boolean;
  audioSkippedReason?: string;
  ttsWarning?: string;
}

const ankiKey = (local: boolean) => [...QUERY_KEYS.DICTIONARY, 'anki-status', local] as const;

export function useAnkiStatusQuery(enabled = true) {
  const local = detectTauri();
  return useQuery<AnkiPushStatus>({
    queryKey: ankiKey(local),
    ...(local ? localOptions : {}),
    enabled,
    queryFn: async () => {
      if (local) return localAnkiStatus();
      const response = await fetch(`${GATEWAY_BASE_URL}/api/flashcards/anki/status`);
      if (!response.ok) throw new Error('暂时无法读取 Anki 推送状态。');
      return (await response.json()) as AnkiPushStatus;
    },
    staleTime: 1000 * 30,
  });
}

/** AnkiConnect 开关/端点（endpoint 仅本机回环）。 */
export function useSaveAnkiSettingsMutation() {
  const queryClient = useQueryClient();
  const local = detectTauri();
  return useMutation({
    ...(local ? localOptions : {}),
    mutationFn: async (patch: { enabled?: boolean; endpoint?: string }) => {
      if (local) return localSaveAnkiSettings(patch);
      const response = await fetch(`${GATEWAY_BASE_URL}/api/flashcards/anki/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(payload?.error?.userMessage ?? 'Anki 设置保存失败。');
      }
      return (await response.json()) as Pick<AnkiPushStatus, 'enabled' | 'endpoint'>;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ankiKey(local) }),
  });
}

export interface AnkiPushTts {
  provider: string;
  baseUrl?: string;
  localBaseUrl?: string;
  localApiKey?: string;
  region?: string;
  apiKey?: string;
  voice?: string;
  model?: string;
  rate?: number;
  gender?: 'FEMALE' | 'MALE';
}

/** 推送生词卡到本机 Anki。语音凭证仅用于本次合成。 */
export function usePushToAnkiMutation() {
  return useMutation({
    ...(detectTauri() ? localOptions : {}),
    gcTime: 0,
    mutationFn: async (payload: {
      userId?: string;
      cardId: string;
      formatId?: string;
      deckName?: string;
      tts?: AnkiPushTts;
    }) => {
      const { userId = DEFAULT_USER_ID, ...request } = payload;
      if (usesLocalReview(userId)) return localPushAnki(request);
      const response = await fetch(`${GATEWAY_BASE_URL}/api/flashcards/anki/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: DEFAULT_USER_ID, ...payload }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(data?.error?.userMessage ?? '推送到 Anki 失败。');
      }
      return (await response.json()) as AnkiPushResult;
    },
  });
}

/** .apkg 分析结果（只读；模板草稿需用户确认映射后另存）。 */
export interface ApkgModelDraft {
  modelName: string;
  ankiFields: string[];
  front: string;
  back: string;
  css: string;
  fieldMapping: Record<string, string | null>;
  compatIssues: string[];
  exampleNoteCount: number;
}

export interface ApkgAnalysis {
  digest?: string;
  fileLabel: string;
  noteCount: number;
  cardCount: number;
  decks: Array<{ name: string; noteCount: number }>;
  models: ApkgModelDraft[];
  mediaFileCount: number;
  mediaRefCount: number;
  truncated: boolean;
}

export interface ApkgImportResult {
  created: number;
  skippedDuplicate: number;
  skippedEmpty: number;
  mediaSkipped: number;
  mediaStored: number;
  decks: string[];
  truncated: boolean;
}

/** .apkg 只读分析（牌组/笔记计数 + 模板草稿 + 映射推测；不写库）。 */
export function useAnalyzeApkgMutation() {
  return useMutation({
    ...(detectTauri() ? localOptions : {}),
    mutationFn: async (filePath: string) => {
      if (detectTauri()) return localAnalyzeApkg(filePath);
      const response = await fetch(`${GATEWAY_BASE_URL}/api/flashcards/apkg/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(data?.error?.userMessage ?? '.apkg 分析失败。');
      }
      return (await response.json()) as ApkgAnalysis;
    },
  });
}

/** .apkg 导出（自研卡 → Anki 包；二进制下载，移动端同步通道）。 */
export function useExportApkgMutation() {
  return useMutation({
    ...(detectTauri() ? localOptions : {}),
    mutationFn: async (payload: {
      userId?: string;
      language?: 'ja' | 'en' | 'ko';
      deckName?: string;
      formatId?: string;
      maxCards?: number;
    }) => {
      const { userId = DEFAULT_USER_ID, ...request } = payload;
      if (usesLocalReview(userId)) return localExportApkg(request);
      const response = await fetch(`${GATEWAY_BASE_URL}/api/flashcards/apkg/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: DEFAULT_USER_ID, ...payload }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(data?.error?.userMessage ?? '.apkg 导出失败。');
      }
      const disposition = response.headers.get('Content-Disposition') ?? '';
      const match = disposition.match(/filename\*=UTF-8''([^;]+)/);
      const filename = match?.[1] ? decodeURIComponent(match[1]) : 'cards.apkg';
      const blob = await response.blob();
      return { blob, filename };
    },
  });
}

/** .apkg 笔记搬家（笔记 → FSRS 卡；进度一律 NEW；去重；媒体入库/计数）。 */
export function useCancelApkgImportMutation() {
  return useMutation({ ...localOptions, mutationFn: localCancelApkgImport });
}

export function useImportApkgNotesMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    ...(detectTauri() ? localOptions : {}),
    mutationFn: async (payload: {
      requestId?: string;
      filePath: string;
      digest?: string;
      userId?: string;
      language: 'ja' | 'en' | 'ko';
      deckNames?: string[];
      maxNotes?: number;
    }) => {
      const { requestId, userId = DEFAULT_USER_ID, ...request } = payload;
      if (usesLocalReview(userId)) {
        if (!requestId) throw new Error('缺少导入任务编号。');
        return localImportApkg(request, requestId);
      }
      const response = await fetch(`${GATEWAY_BASE_URL}/api/flashcards/apkg/import-notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, ...request }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as {
          error?: { userMessage?: string };
        } | null;
        throw new Error(data?.error?.userMessage ?? '.apkg 导入失败。');
      }
      return (await response.json()) as ApkgImportResult;
    },
    onSuccess: async (_, request) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.CARDS }),
        queryClient.invalidateQueries({ queryKey: ['desktop', 'local-review', request.language] }),
      ]);
    },
  });
}

