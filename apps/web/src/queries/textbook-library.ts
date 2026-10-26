import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { logger } from '@lexdistill/shared';
import { parseTextbookAST, type TextbookAST } from '@lexdistill/document-model';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import {
  GatewayRequestError,
  readGatewayErrorCode,
  readGatewayErrorDetails,
  readGatewayUserMessage,
} from '../lib/gateway-error.js';
import type { TextbookBook } from '../models/textbook.js';
import { convertAstToTextbookBook } from '../components/importer/textbook-converter.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

/** P1-2 拆分：教材 / 批注组（自 原聚合层 逐行平移，仅改 import）。 */

/**
 * 教材知识树查询（Gateway documents 为 SSOT；成功空库返回空数组，
 * 读取失败交给 Query 保留缓存并暴露错误，不把失败伪装为空库）。
 *
 * QueryKey 豁免说明（G2）：本键不带 track——documents 按 userId 隔离，
 * 教材 Tab 仅在 ja 轨道开放（见 learning-shell allowedTabs），无跨语种串扰；
 * kana 为 JA 唯一底座、news-topics 为语言中立，均同理豁免。
 */
export function useTextbooksQuery(userId = DEFAULT_USER_ID) {
  return useQuery<TextbookBook[]>({
    queryKey: [...QUERY_KEYS.TEXTBOOKS, userId],
    queryFn: async () => {
      try {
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
            const dynamicBooks: TextbookBook[] = [];
            for (const doc of docs) {
              if (doc.astJson) {
                try {
                  const parsed = parseTextbookAST(JSON.parse(doc.astJson));
                  if (parsed.ok) dynamicBooks.push({ ...convertAstToTextbookBook(parsed.value), documentId: doc.id });
                } catch {
                  // ignore corrupt ast
                }
              }
            }
            return dynamicBooks;
          }
        }
      } catch (e) {
        logger.debug('[useTextbooksQuery] failed to load documents from gateway', e);
        throw e instanceof GatewayRequestError ? e : new GatewayRequestError('暂时无法读取已保存教材。');
      }
      return [];
    },
    staleTime: 1000 * 60 * 5,
  });
}

/** 追加导入教材并持久化至 Gateway SQLite */
export function useImportTextbookMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (book: TextbookBook) => {
      const ast = book.canonicalAst;
      if (!ast) throw new Error('缺少教材规范底稿，请重新选择结构化文件');
      const response = await apiClient.api.documents[':userId'].$post({
          param: { userId },
          json: {
            id: book.id,
            title: book.title,
            sourceKind: 'user_import',
            // E：入库语种跟 AST（JA/EN/KO → ja/en/ko），缺席回退 ja，不写死。
            language: book.language === 'EN' ? 'en' : book.language === 'KO' ? 'ko' : 'ja',
            content: ast.description || book.title,
            astJson: JSON.stringify(ast),
            sourcePublisher: book.publisher || '用户自主导入',
          },
        });
      if (!response.ok) throw new Error('教材保存失败，请重试导入');
      return book;
    },
    onSuccess: (book) => {
      queryClient.setQueryData<TextbookBook[]>([...QUERY_KEYS.TEXTBOOKS, userId], (prev = []) => [
        book,
        ...prev.filter((b) => b.id !== book.id),
      ]);
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TEXTBOOKS });
    },
  });
}

/** 课文划线批注查询 (依托 Hono RPC 端到端强类型系统) */
export interface ImportPdfResult {
  book: TextbookAST;
  classification: {
    pdfType: string;
    pageCount: number;

    selectedPages: number[];
    /** CMD-08 全部页夹持：超限未失败而是对首窗转换（无夹持时缺席） */
    clampedFromAll?: boolean;
  };
  stats: {
    lessons: number;
    dialogues: number;
  };
}

export interface ImportDocumentResult {
  documentId: string;
  title: string;
  lessons: number;
}

/**
 * 统一文档导入（EPUB/MOBI/文本/URL 同一命令；PDF 专线另走 import-pdf）。
 * 后端只接受本机绝对路径（filePath）/直传文本/网址，不收浏览器 File 上传——
 * 浏览器 File 无本地路径，EPUB/MOBI 请填本机路径（桌面端）或改走网址/文本。
 */
export function useImportDocumentMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      vars: { filePath: string } | { url: string } | { text: string; filename?: string }
    ): Promise<ImportDocumentResult> => {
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
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TEXTBOOKS });
    },
    onError: (e) => {
      logger.debug('[useImportDocumentMutation] document import failed', e);
    },
  });
}

export interface EnrichLessonResult {
  enrichedLessons: number;
  vocabularies: number;
  grammarPoints: number;
  dropped: number;
  draftsProposed: number;
}
/**
 * AI 抽生词：POST /api/documents/:userId/:documentId/enrich { lessonId? }。
 * 网关侧调模型抽取 + 接地校验后写回课文 AST；前端失效教材查询重拉。
 * 无模型连接时网关返回 E_ENRICH_NO_ADAPTER，这里只透出 userMessage。
 */
export function useEnrichLessonMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { documentId: string; lessonId?: string }): Promise<EnrichLessonResult> => {
      // 抽取走所选运行时（缺席走默认 codex-acp）。
      const runtimeId = usePreferencesStore.getState().agentRuntimeId;
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/${encodeURIComponent(vars.documentId)}/enrich`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(vars.lessonId ? { lessonId: vars.lessonId } : {}),
            ...(runtimeId ? { runtimeId } : {}),
          }),
        }
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        throw new GatewayRequestError(readGatewayUserMessage(payload, `抽生词失败（HTTP ${res.status}）`), {
          code: readGatewayErrorCode(payload),
          details: readGatewayErrorDetails(payload),
        });
      }
      const p = (payload ?? {}) as Partial<EnrichLessonResult>;
      return {
        enrichedLessons: Number(p.enrichedLessons ?? 0),
        vocabularies: Number(p.vocabularies ?? 0),
        grammarPoints: Number(p.grammarPoints ?? 0),
        dropped: Number(p.dropped ?? 0),
        draftsProposed: Number(p.draftsProposed ?? 0),
      };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TEXTBOOKS });
    },
    onError: (e) => {
      logger.debug('[useEnrichLessonMutation] enrich failed', e);
    },
  });
}

export interface AppendPdfResult {
  documentId: string;
  addedLessons: number;
  addedDialogues: number;
  totalLessons: number;
}

export interface TextbookLessonQuizResult {
  questions: Array<Record<string, unknown>>;
  collectionId: string;
  bookTitle: string;
  lessonTitle: string;
}

/**
 * 本课真出题：POST /api/textbook-quiz/:userId { documentId, lessonId, count }。
 * 只消费本课 AST 已有语料（自带习题 → 生词 → 对话），无语料如实报错并指路 AI 抽生词；
 * 题目同步收进练习队列（转卡防线不变），返回给调用方即时开练。
 */
export function useTextbookLessonQuizMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (vars: {
      documentId: string;
      lessonId: string;
      count?: number;
    }): Promise<TextbookLessonQuizResult> => {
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
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.PRACTICE_COLLECTIONS });
    },
    onError: (e) => {
      logger.debug('[useTextbookLessonQuizMutation] quiz failed', e);
    },
  });
}

