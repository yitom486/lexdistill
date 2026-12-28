import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { AnnotationItemSchema } from '@lexdistill/protocol';
import { logger } from '@lexdistill/shared';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import {
  GatewayRequestError,
  readGatewayErrorCode,
  readGatewayErrorDetails,
  readGatewayUserMessage,
} from '../lib/gateway-error.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

import { usesLocalReview } from '../platform/local-review.js';
import { annotate, recordExposures, type ReadingExposure, savePosition, textbookRequest, type AnnotationCursor, type AnnotationInput, type ReadingPositionLocator } from '../platform/textbook-request.js';
export type { ReadingPositionLocator } from '../platform/textbook-request.js';

async function gatewayAnnotations(documentId: string, userId: string) {
  const res = await apiClient.api.annotations[':userId'][':documentId'].$get({ param: { userId, documentId } });
  if (!res.ok) throw new Error('批注读取失败，请重试。');
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error('批注内容无法读取，请重试。');
  return list;
}

export function useAnnotationCountQuery(documentId: string, userId: string) {
  const local = usesLocalReview(userId);
  return useQuery({
    ...(local && { networkMode: 'always', retry: false } as const),
    queryKey: [...QUERY_KEYS.ANNOTATIONS, userId, documentId, 'count'],
    queryFn: async () => {
      if (!local) return (await gatewayAnnotations(documentId, userId)).length;
      const result = z.object({
        documentId: z.literal(documentId), count: z.number().int().safe().nonnegative(),
      }).strict().safeParse(await textbookRequest({ kind: 'annotationCount', documentId }));
      if (!result.success) throw new Error('批注数量无法确认，请重新读取。');
      return result.data.count;
    },
    enabled: Boolean(documentId),
    staleTime: 120_000,
  });
}

const pageSize = 30;
const cursor = z.object({
  createdAt: z.string().min(1), id: z.string().min(1),
}).strict();
const annotationsReceipt = z.object({
  documentId: z.string(), before: cursor.nullable(), hasMore: z.boolean(),
  annotations: AnnotationItemSchema.extend({
    ...cursor.shape, createdBy: z.enum(['USER', 'AGENT']), startOffset: z.number().int(), endOffset: z.number().int(),
  }).array().max(pageSize),
}).strict();

export function useAnnotationsQuery(documentId: string, userId: string, before: AnnotationCursor | null) {
  const local = usesLocalReview(userId);
  return useQuery({
    ...(local && { networkMode: 'always', retry: false, gcTime: 0 } as const),
    queryKey: [...QUERY_KEYS.ANNOTATIONS, userId, documentId, 'page', before],
    queryFn: async () => {
      if (!local) return { annotations: await gatewayAnnotations(documentId, userId), next: null };
      const receipt = annotationsReceipt.safeParse(await textbookRequest({ kind: 'annotationPage', documentId, before }));
      const invalid = '批注与当前档案、文档或分页位置不符，请重新读取。';
      if (!receipt.success) throw new Error(invalid);
      const page = receipt.data;
      const rows = page.annotations;
      if (page.documentId !== documentId || before?.id !== page.before?.id || before?.createdAt !== page.before?.createdAt ||
          (page.hasMore && rows.length !== pageSize) || new Set(rows.map(row => row.id)).size !== rows.length ||
          rows.some((row, i) => {
            const prev = rows[i - 1] ?? before;
            return row.userId !== userId || row.documentId !== documentId || (prev &&
              (row.createdAt > prev.createdAt || (row.createdAt === prev.createdAt && row.id >= prev.id)));
          })) throw new Error(invalid);
      const last = rows.at(-1);
      return { annotations: rows, next: page.hasMore && last ? { id: last.id, createdAt: last.createdAt } : null };
    },
    enabled: Boolean(documentId),
    staleTime: 120_000,
  });
}

/** 新增课文划线批注 */
export function useAddAnnotationMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();

  const local = usesLocalReview(userId);
  const pending = useRef<{ key: string; id: string } | null>(null);
  return useMutation({
    ...(local && { networkMode: 'always', retry: false } as const),
    mutationFn: async (input: AnnotationInput) => {
      if (local) {
        // A lost response leaves the original attempt available for an explicit retry.
        const key = JSON.stringify([userId, input]);
        if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
        const attempt = pending.current;
        const saved = await annotate(attempt.id, input);
        if (pending.current === attempt) pending.current = null;
        return saved;
      }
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
      return queryClient.invalidateQueries({
        queryKey: [...QUERY_KEYS.ANNOTATIONS, userId, variables.documentId],
      });
    },
  });
}

type Position = ReadingPositionLocator & { revision?: string };

function positionFrom(raw: unknown): Position | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Position = {};
  if ('lessonId' in raw && typeof raw.lessonId === 'string') out.lessonId = raw.lessonId;
  if ('page' in raw && typeof raw.page === 'number' && Number.isFinite(raw.page)) out.page = raw.page;
  if ('viewMode' in raw && typeof raw.viewMode === 'string') out.viewMode = raw.viewMode;
  if ('revision' in raw && typeof raw.revision === 'string') out.revision = raw.revision;
  return out;
}

const positionKey = (userId: string, documentId: string) => [...QUERY_KEYS.DOCUMENTS, 'position', userId, documentId];

async function gatewayLocator(userId: string, documentId: string): Promise<unknown> {
  const res = await fetch(
    `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/${encodeURIComponent(documentId)}/position`
  );
  if (!res.ok) throw new Error('阅读位置读取失败，请重试。');
  const payload: unknown = await res.json().catch(() => null);
  const position = payload && typeof payload === 'object' && 'position' in payload ? payload.position : null;
  return position && typeof position === 'object' && 'locator' in position ? position.locator : null;
}

/** 阅读位置查询（无记录回 null；documentId 为空时禁用）。 */
export function useReadingPositionQuery(documentId?: string, userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  return useQuery<Position | null>({
    ...(local && { networkMode: 'always', retry: false } as const),
    queryKey: positionKey(userId, documentId ?? ''),
    queryFn: async () => {
      if (!documentId) return null;
      try {
        const locator = local
          ? await textbookRequest({ kind: 'position', documentId })
          : await gatewayLocator(userId, documentId);
        return positionFrom(locator);
      } catch (e) {
        logger.debug('[useReadingPositionQuery] failed', e);
        throw e instanceof Error ? e : new Error('阅读位置读取失败，请重试。');
      }
    },
    enabled: Boolean(documentId),
    staleTime: 1000 * 60 * 2,
  });
}

/** Both the chapter list and the reader update this cursor. Serialize their writes per profile. */
export function useSaveReadingPositionMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && { networkMode: 'always', retry: false, scope: { id: 'reading-position:' + userId } } as const),
    mutationFn: async (vars: { documentId: string; locator: ReadingPositionLocator }) => {
      if (local) {
        const queryKey = positionKey(userId, vars.documentId);
        await queryClient.cancelQueries({ queryKey });
        const baseline = queryClient.getQueryData<Position | null>(queryKey);
        if (baseline === undefined || (baseline && !baseline.revision)) throw new Error('请先读取当前阅读位置。');
        return positionFrom(await savePosition(vars.documentId, vars.locator, baseline?.revision ?? null));
      }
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
    onSuccess: (saved, vars) => {
      queryClient.setQueryData(positionKey(userId, vars.documentId), saved ?? vars.locator);
    },
    onError: (e, vars) => {
      logger.debug('[useSaveReadingPositionMutation] failed', e);
      if (local) return queryClient.invalidateQueries({ queryKey: positionKey(userId, vars.documentId) });
    },
  });
}

/** Two readers share the same 30-word limit and daily receipt. */
export function useRecordReadingExposuresMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && { networkMode: 'always', retry: false } as const),
    mutationFn: async ({ terms, ...scope }: ReadingExposure) => {
      const batch = terms.slice(0, 30);
      if (local) return recordExposures({ ...scope, terms: batch });
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/${encodeURIComponent(scope.documentId)}/reading-exposures`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lessonId: scope.lessonId, language: scope.language, terms: batch }),
        }
      );
      if (!res.ok) throw new Error(`记录阅读相遇失败（HTTP ${res.status}）`);
      const receipt = z.object({ recorded: z.number().int().nonnegative(), skipped: z.boolean() }).safeParse(await res.json());
      if (!receipt.success) throw new Error('相遇词记录无法确认，请重试。');
      return receipt.data;
    },
    onSuccess: (_, { language }) => {
      void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.DICTIONARY, 'encountered', language, userId] });
    },
    onError: (e) => logger.debug('[useRecordReadingExposuresMutation] failed', e),
  });
}
