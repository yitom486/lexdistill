import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { logger } from '@lexdistill/shared';
import { parseTextbookAST } from '@lexdistill/document-model';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import {
  GatewayRequestError,
  readGatewayErrorCode,
  readGatewayErrorDetails,
  readGatewayUserMessage,
} from '../lib/gateway-error.js';
import { gatewayShelfBook, readShelf, readShelfTitles, type ShelfBook, type ShelfView } from '../platform/textbook-shelf.js';
import { convertAstToTextbookBook } from '../components/importer/textbook-converter.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

import { usesLocalReview } from '../platform/local-review.js';
import type { TrackLanguage } from '../learning/learning-shell.js';
import type { GeneratedQuestion } from '@lexdistill/protocol';
import {
  type FileKind, localImportText, localImportBookFile, localImportDocumentPath, localImportWebArticle, localLessonQuiz, textbookRequest,
} from '../platform/textbook-request.js';

export function useLocalTextbookTitles(userId: string, language: TrackLanguage) {
  return useQuery({
    queryKey: [...QUERY_KEYS.TEXTBOOKS, userId, 'titles', language],
    networkMode: 'always', retry: false, staleTime: 5 * 60_000,
    queryFn: async () => {
      if (!usesLocalReview(userId)) throw new Error('请先选择本地档案。');
      try {
        return readShelfTitles(await textbookRequest({ kind: 'shelfTitles', language }), language);
      } catch {
        throw new Error('暂时无法读取已保存教材。');
      }
    },
  });
}

/** 同一档案的教材与公共课程跨语种共用列表，展示时按语种筛选。 */
export function useTextbookShelfQuery(userId = DEFAULT_USER_ID, view: ShelfView = 'library') {
  const local = usesLocalReview(userId);
  return useQuery<ShelfBook[]>({
    ...(local && { networkMode: 'always', retry: false } as const),
    queryKey: [...QUERY_KEYS.TEXTBOOKS, userId, 'shelf', view, local],
    queryFn: async () => {
      try {
        if (local) return readShelf(await textbookRequest({ kind: 'shelf', view }));
        const res = await apiClient.api.documents[':userId'].$get({ param: { userId } });
        if (!res.ok) {
          const payload: unknown = await res.json().catch(() => null);
          throw new GatewayRequestError(readGatewayUserMessage(payload, '暂时无法读取已保存教材。'), {
            code: readGatewayErrorCode(payload),
          });
        }
        if (res.ok) {
          const docs = await res.json();
          if (Array.isArray(docs) && docs.length > 0) {
            const dynamicBooks: ShelfBook[] = [];
            for (const doc of docs) {
              if (doc.astJson) {
                try {
                  const parsed = parseTextbookAST(JSON.parse(doc.astJson));
                  if (parsed.ok) dynamicBooks.push(gatewayShelfBook(convertAstToTextbookBook(parsed.value), doc.id, view));
                } catch {
                  // ignore corrupt ast
                }
              }
            }
            return dynamicBooks;
          }
        }
      } catch (e) {
        logger.debug('[useTextbookShelfQuery] failed to load documents', e);
        throw e instanceof GatewayRequestError ? e : new GatewayRequestError('暂时无法读取已保存教材。');
      }
      return [];
    },
    staleTime: 1000 * 60 * 5,
  });
}

export interface ImportDocumentResult {
  language?: TrackLanguage;
  documentId: string;
  title: string;
  lessons: number;
}

/**
 * 统一文档导入（EPUB/MOBI/文本/URL 同一命令）。
 * 后端只接受本机绝对路径（filePath）/直传文本/网址，不收浏览器 File 上传——
 * 浏览器 File 无本地路径，EPUB/MOBI 请填本机路径（桌面端）或改走网址/文本。
 */
export function useImportDocumentMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && { networkMode: 'always', retry: false, gcTime: 0 } as const),
    mutationFn: async (
      vars: { filePath: string } | { url: string } | { text: string; filename?: string } | { pickBookFile: FileKind }
    ): Promise<ImportDocumentResult | null> => {
      if ('pickBookFile' in vars) {
        if (!local) throw new Error('请在默认桌面档案中选择教材文件。');
        return localImportBookFile(vars.pickBookFile);
      }
      if (local) {
        if ('text' in vars) return localImportText(vars.text, vars.filename);
        if ('filePath' in vars) return localImportDocumentPath(vars.filePath);
        return localImportWebArticle(vars.url);
      }
      const res = await fetch(`${GATEWAY_BASE_URL}/api/library/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, ...vars }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        throw new GatewayRequestError(readGatewayUserMessage(payload, `文档导入失败（HTTP ${res.status}）`), {
          code: readGatewayErrorCode(payload),
          details: readGatewayErrorDetails(payload),
        });
      }
      const body =
        typeof payload === 'object' && payload !== null
          ? (payload as { documentId?: unknown; title?: unknown; lessons?: unknown })
          : {};
      if (typeof body.documentId !== 'string') throw new Error('导入返回缺少 documentId');
      return {
        documentId: body.documentId,
        title: typeof body.title === 'string' ? body.title : '未命名文档',
        lessons: typeof body.lessons === 'number' ? body.lessons : 0,
      };
    },
    onSuccess: (result) => {
      if (!result) return;
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TEXTBOOKS });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DOCUMENTS });
    },
    onError: (e) => {
      logger.debug('[useImportDocumentMutation] document import failed', e);
    },
  });
}

export interface TextbookLessonQuizResult {
  localQuestions?: GeneratedQuestion[];
  questions: Array<Record<string, unknown>>;
  collectionId: string;
  bookTitle: string;
  lessonTitle: string;
}

/**
 * 桌面本地在一笔事务内保存练习队列和客观题。浏览器另行保存题库。
 * 只消费本课 AST 已有语料（自带习题 → 生词 → 对话），无语料如实报错并指路 AI 抽生词；
 * 题目同步收进练习队列（转卡防线不变），返回给调用方即时开练。
 */
export function useTextbookLessonQuizMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  const previous = useRef<{ scope: string; id: string } | null>(null);
  return useMutation({
    ...(local && { networkMode: 'always', retry: false, gcTime: 0 } as const),
    mutationFn: async ({ language, ...vars }: {
      documentId: string;
      lessonId: string;
      language: TrackLanguage;
      count?: number;
    }): Promise<TextbookLessonQuizResult> => {
      if (local) {
        const count = Number.isFinite(vars.count) ? Math.max(1, Math.min(20, Math.floor(vars.count!))) : 5;
        const scope = JSON.stringify([userId, language, vars.documentId, vars.lessonId, count]);
        if (previous.current?.scope !== scope) previous.current = { scope, id: crypto.randomUUID() };
        const requestId = previous.current.id;
        const result = await localLessonQuiz({ ...vars, language, count, requestId });
        if (previous.current?.id === requestId) previous.current = null;
        return result;
      }
      const res = await fetch(`${GATEWAY_BASE_URL}/api/textbook-quiz/${encodeURIComponent(userId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(vars),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        throw new GatewayRequestError(readGatewayUserMessage(payload, `本课出题失败（HTTP ${res.status}）`), {
          code: readGatewayErrorCode(payload),
          details: readGatewayErrorDetails(payload),
        });
      }
      const p = (payload ?? {}) as Record<string, unknown>;
      return {
        questions: Array.isArray(p.questions)
          ? (p.questions as Array<Record<string, unknown>>)
          : [],
        collectionId: typeof p.collectionId === 'string' ? p.collectionId : '',
        bookTitle: typeof p.bookTitle === 'string' ? p.bookTitle : '',
        lessonTitle: typeof p.lessonTitle === 'string' ? p.lessonTitle : '',
      };
    },
    onSuccess: (_, { language }) => {
      if (local) void queryClient.invalidateQueries({ queryKey: [...QUERY_KEYS.QUESTIONS, userId, language] });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PRACTICE_COLLECTIONS });
    },
    onError: (e) => {
      logger.debug('[useTextbookLessonQuizMutation] quiz failed', e);
    },
  });
}

