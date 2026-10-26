import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { logger } from '@lexdistill/shared';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import {
  GatewayRequestError,
  readGatewayErrorCode,
  readGatewayErrorDetails,
  readGatewayUserMessage,
} from '../lib/gateway-error.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

export function useAnnotationsQuery(documentId: string, userId = DEFAULT_USER_ID) {
  return useQuery({
    queryKey: [...QUERY_KEYS.ANNOTATIONS, userId, documentId],
    queryFn: async () => {
      if (!documentId) return [];
      try {
        const res = await apiClient.api.annotations[':userId'][':documentId'].$get({
          param: { userId, documentId },
        });
        if (!res.ok) throw new Error('批注读取失败，请重试。');
        const list = await res.json();
        if (!Array.isArray(list)) throw new Error('批注内容无法读取，请重试。');
        return list;
      } catch (e) {
        logger.debug('[useAnnotationsQuery] Hono RPC failed to load annotations', e);
        throw e instanceof Error ? e : new Error('批注读取失败，请重试。');
      }
    },
    enabled: Boolean(documentId),
    staleTime: 1000 * 60 * 2,
  });
}

/** 新增课文划线批注 */
export function useAddAnnotationMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      documentId: string;
      kind: 'KEY_POINT' | 'VOCAB' | 'GRAMMAR' | 'EXAM_TRAP' | 'PARAPHRASE';
      quote: string;
      note?: string;
      startOffset?: number;
      endOffset?: number;
    }) => {
      const res = await apiClient.api.annotations[':userId'].$post({
        param: { userId },
        json: input,
      });
      if (res.ok) {
        return await res.json();
      }
      throw new Error('保存批注失败');
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({
        queryKey: [...QUERY_KEYS.ANNOTATIONS, userId, variables.documentId],
      });
    },
  });
}

export interface ReadingPositionLocator {
  lessonId?: string;
  page?: number;
  viewMode?: string;
}

/** 阅读位置查询（无记录回 null；documentId 为空时禁用）。 */
export function useReadingPositionQuery(documentId?: string, userId = DEFAULT_USER_ID) {
  return useQuery<ReadingPositionLocator | null>({
    queryKey: [...QUERY_KEYS.DOCUMENTS, 'position', userId, documentId ?? ''],
    queryFn: async () => {
      if (!documentId) return null;
      try {
        const res = await fetch(
          `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/${encodeURIComponent(documentId)}/position`
        );
        if (!res.ok) throw new Error('阅读位置读取失败，请重试。');
        const payload: unknown = await res.json().catch(() => null);
        const position =
          typeof payload === 'object' && payload !== null && 'position' in payload
            ? (payload as { position: unknown }).position
            : null;
        if (!position || typeof position !== 'object') return null;
        const locator = (position as { locator?: unknown }).locator;
        if (!locator || typeof locator !== 'object' || Array.isArray(locator)) return null;
        const out: ReadingPositionLocator = {};
        const rec = locator as Record<string, unknown>;
        if (typeof rec.lessonId === 'string') out.lessonId = rec.lessonId;
        if (typeof rec.page === 'number' && Number.isFinite(rec.page)) out.page = rec.page;
        if (typeof rec.viewMode === 'string') out.viewMode = rec.viewMode;
        return out;
      } catch (e) {
        logger.debug('[useReadingPositionQuery] failed', e);
        throw e instanceof Error ? e : new Error('阅读位置读取失败，请重试。');
      }
    },
    enabled: Boolean(documentId),
    staleTime: 1000 * 60 * 2,
  });
}

/** 阅读位置保存（静默：失败只记 debug，不打扰阅读）。 */
export function useSaveReadingPositionMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { documentId: string; locator: ReadingPositionLocator }) => {
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/${encodeURIComponent(vars.documentId)}/position`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ locator: vars.locator }),
        }
      );
      if (!res.ok) throw new Error(`保存阅读位置失败（HTTP ${res.status}）`);
    },
    onSuccess: (_, vars) => {
      queryClient.setQueryData(
        [...QUERY_KEYS.DOCUMENTS, 'position', userId, vars.documentId],
        vars.locator
      );
    },
    onError: (e) => logger.debug('[useSaveReadingPositionMutation] failed', e),
  });
}

/**
 * 打开课次即记（reading 源）：把该课生词表记为见过，同课同天一次。
 * 词面/读音取自课文 AST（非 NLP），静默失败；返回 { recorded, skipped }。
 */
export function useRecordReadingExposuresMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (vars: {
      documentId: string;
      lessonId: string;
      language: string;
      terms: Array<{ headword: string; reading?: string }>;
    }): Promise<{ recorded: number; skipped: boolean }> => {
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/${encodeURIComponent(vars.documentId)}/reading-exposures`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            lessonId: vars.lessonId,
            language: vars.language,
            terms: vars.terms.slice(0, 30),
          }),
        }
      );
      if (!res.ok) throw new Error(`记录阅读相遇失败（HTTP ${res.status}）`);
      const payload: unknown = await res.json().catch(() => null);
      const rec = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<
        string,
        unknown
      >;
      return {
        recorded: typeof rec.recorded === 'number' ? rec.recorded : 0,
        skipped: rec.skipped === true,
      };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DICTIONARY });
    },
    onError: (e) => logger.debug('[useRecordReadingExposuresMutation] failed', e),
  });
}

