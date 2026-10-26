import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { logger } from '@lexdistill/shared';
import { SavedStructureSchema } from '../lib/document-structure.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import {
  TocEntrySchema,
  SaveTextbookOutlineResultSchema,
  type SaveTextbookOutlineRequest,
  type TextbookPipelineSettings,
} from '@lexdistill/document-model';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import {
  GatewayRequestError,
  readGatewayErrorCode,
  readGatewayErrorDetails,
  readGatewayUserMessage,
} from '../lib/gateway-error.js';
import {
  TextbookInspectionResultSchema,
  type TextbookInspectionResult,
  type TextbookInspectionDocSummary,
} from '@lexdistill/protocol';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { fetchPdfGateway } from './textbook-gateway.js';

export type { TextbookInspectionResult, TextbookInspectionDocSummary };

export interface PdfPageHeading {
  page: number;
  level: number;
  text: string;
  /** 版式特征（map-pdf 有解析信号时才带；透传给分类用） */
  relSize?: number;
  bold?: boolean;
  centered?: boolean;
  standalone?: boolean;
  hasNumbering?: boolean;
  structRole?: string;
}

export interface PdfTocEntry {
  label: string;
  lessonNo: string;
  printedPage: number;
}

export interface MapPdfResult {
  classification: {
    pdfType: string;
    pageCount: number;

    selectedPages: number[];
  };
  window: number[];
  headings: PdfPageHeading[];
  tocEntries: PdfTocEntry[];
  /** CMD-LINGUA-P1A：目录来源（老网关缺席即视为 none）。 */
  outlineSource?: 'embedded' | 'none';
  /** 校验后的原生目录条目（physicalPage 必合法；none 时缺席或空）。 */
  embeddedOutline?: Array<{ title: string; level: number; physicalPage: number }>;
  /** 旧结构预览接口的目录区间字段（未检测到时为 null 或缺席） */
  detectedTocRange?: {
    startPage: number;
    endPage: number;
    confidence: number;
    reason: string;
    candidates?: Array<{ fromPage: number; toPage: number; score: number; reasons?: string[] }>;
  } | null;
}

export type StructureHeading = {
  page: number;
  text: string;
  relSize?: number;
  bold?: boolean;
  centered?: boolean;
  standalone?: boolean;
  hasNumbering?: boolean;
  structRole?: string;
};
export type StructureClassKind = 'lesson' | 'section' | 'toc' | 'noise';
export interface StructureClassItem {
  text: string;
  page: number;
  kind: StructureClassKind;
  lessonNo: string | null;
  skillId: string | null;
}
export interface SavedStructure {
  documentId: string;
  headings: StructureHeading[];
  classes: StructureClassItem[];
  model: string;
  effort: string;
  dropped: number;
  createdAt: string;
}

/** 读回已存分类（无记录返回 null，不报错）。 */
export function useDocumentStructureQuery(documentId: string | undefined, userId = DEFAULT_USER_ID) {
  return useQuery<SavedStructure | null>({
    queryKey: [...QUERY_KEYS.TEXTBOOKS, userId, documentId ?? '', 'structure'],
    enabled: Boolean(documentId),
    queryFn: async () => {
      if (!documentId) return null;
      const res = await fetch(
        `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/${encodeURIComponent(documentId)}/structure`
      );
      if (!res.ok) throw new Error('教材结构存档读取失败，请重试。');
      const payload: unknown = await res.json();
      if (payload === null) return null;
      const parsed = SavedStructureSchema.safeParse(payload);
      if (!parsed.success) throw new Error('教材结构存档格式不完整，请重试。');
      if (parsed.data.documentId !== documentId) throw new Error('教材结构存档与当前教材不匹配。');
      return parsed.data;
    },
    staleTime: 1000 * 60 * 5,
  });
}



export interface ExecuteTextbookPipelineVars extends Partial<TextbookPipelineSettings> {
  documentId?: string;
  title: string;
  language?: string;
  filename?: string;
  filePath?: string;
  model?: string;
  effort?: string;
  forceOverwrite?: boolean;
  tocEntries: unknown[];
  lessonJobs?: Array<{
    lessonId: string;
    text: string;
  }>;
}

export interface ExecuteTextbookPipelineResult {
  task: { id: string; status: string; lessons?: number };
  documentId: string;
  title: string;
  lessonCount: number;
  allLessonsReady: boolean;
  successfulLessons: number;
  failedLessons: number;
  errors: Array<{ lessonId: string; error: string }>;
}

/**
 * AI-Native 教材一条龙导入流水线（Phase 0 骨架建槽 + Phase 1&2 Worker并发提炼与白名单回填）。
 */
export async function requestExecuteTextbookPipeline(
  userId: string,
  vars: ExecuteTextbookPipelineVars
): Promise<ExecuteTextbookPipelineResult> {
  const url = `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/execute-textbook-pipeline`;
  const res = await fetchPdfGateway(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(vars),
  });
  const payload = (await res.json().catch(() => null)) as ExecuteTextbookPipelineResult | null;
  if (!res.ok || !payload) {
    throw new GatewayRequestError(
      readGatewayUserMessage(payload, `教材导入流水线执行失败（HTTP ${res.status}）`),
      {
        code: readGatewayErrorCode(payload),
        details: readGatewayErrorDetails(payload),
      }
    );
  }
  return payload;
}

export interface InspectTextbookImportVars {
  userId?: string;
  filename: string;
  filePath: string;
}

export async function requestInspectTextbookImport({ userId = DEFAULT_USER_ID, filename, filePath }: InspectTextbookImportVars, signal?: AbortSignal): Promise<TextbookInspectionResult> {
  const res = await fetchPdfGateway(`${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/inspect-import`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, filePath }),
    signal: signal ?? AbortSignal.timeout(60_000),
  });
  const payload: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw new GatewayRequestError(readGatewayUserMessage(payload, '教材检测失败，请重试'), { code: readGatewayErrorCode(payload) });
  }
  const parsed = TextbookInspectionResultSchema.safeParse(payload);
  if (!parsed.success) throw new GatewayRequestError('教材检测结果不完整，请重启网关后重试', { code: 'E_INSPECT_FAILED' });
  return parsed.data;
}

export function useTextbookImportInspectionQuery(vars: InspectTextbookImportVars | undefined) {
  return useQuery({
    queryKey: [...QUERY_KEYS.TEXTBOOKS, vars?.userId ?? DEFAULT_USER_ID, 'inspection', vars?.filePath ?? '', vars?.filename ?? ''],
    enabled: Boolean(vars?.filename),
    queryFn: ({ signal }) => {
      if (!vars) throw new GatewayRequestError('请先选择教材文件');
      return requestInspectTextbookImport(vars, AbortSignal.any([signal, AbortSignal.timeout(60_000)]));
    },
    staleTime: 0,
  });
}

export function useSaveTextbookOutlineMutation(userId = DEFAULT_USER_ID) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (vars: SaveTextbookOutlineRequest) => {
      const response = await fetchPdfGateway(`${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-outline`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(vars.traceId ? { 'X-Textbook-Trace': vars.traceId } : {}) }, body: JSON.stringify(vars),
        signal: AbortSignal.timeout(60_000),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new GatewayRequestError(readGatewayUserMessage(payload, '目录保存失败，请重试'), { code: readGatewayErrorCode(payload) });
      const parsed = SaveTextbookOutlineResultSchema.safeParse(payload);
      if (!parsed.success) throw new GatewayRequestError('目录保存回执不完整，请重新检测');
      return parsed.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TEXTBOOKS });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DOCUMENTS });
    },
  });
}

export interface ExtractTocWithLlmVars {
  traceId?: string;
  filePath?: string;
  file?: File;
  startPage?: number;
  endPage?: number;
  title?: string;
  language?: string;
  model?: string;
  effort?: string;
  /** Agent 运行时 id（缺席走默认 codex-acp；指名即走该运行时池） */
  runtimeId?: string;
}

const ExtractTocWithLlmResultSchema = z.object({ title: z.string().optional(), entries: z.array(TocEntrySchema), tocEndPage: z.number().int().positive(), pageOffset: z.number().int().optional() });
export type ExtractTocWithLlmResult = z.infer<typeof ExtractTocWithLlmResultSchema>;

export async function requestExtractTocWithLlm(
  userId: string,
  vars: ExtractTocWithLlmVars
): Promise<ExtractTocWithLlmResult> {
  const url = `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/extract-toc-llm`;
  let res: Response;
  if (vars.file) {
    const fd = new FormData();
    fd.append('file', vars.file);
    if (vars.startPage !== undefined) fd.append('startPage', String(vars.startPage));
    if (vars.endPage !== undefined) fd.append('endPage', String(vars.endPage));
    if (vars.title) fd.append('title', vars.title);
    if (vars.language) fd.append('language', vars.language);
    if (vars.model) fd.append('model', vars.model);
    if (vars.effort) fd.append('effort', vars.effort);
    if (vars.runtimeId) fd.append('runtimeId', vars.runtimeId);
    res = await fetchPdfGateway(url, { method: 'POST', body: fd, ...(vars.traceId ? { headers: { 'X-Textbook-Trace': vars.traceId } } : {}) });
  } else {
    res = await fetchPdfGateway(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filePath: vars.filePath,
        startPage: vars.startPage,
        endPage: vars.endPage,
        ...(vars.title ? { title: vars.title } : {}),
        ...(vars.language ? { language: vars.language } : {}),
        ...(vars.model ? { model: vars.model } : {}),
        ...(vars.effort ? { effort: vars.effort } : {}),
        ...(vars.runtimeId ? { runtimeId: vars.runtimeId } : {}),
      }),
      ...(vars.traceId ? { headers: { 'Content-Type': 'application/json', 'X-Textbook-Trace': vars.traceId } } : {}),
    });
  }

  const payload: unknown = await res.json().catch(() => null);
  if (!res.ok || !payload) {
    throw new GatewayRequestError(
      readGatewayUserMessage(payload, `大模型提取目录失败（HTTP ${res.status}）`),
      {
        code: readGatewayErrorCode(payload),
        details: readGatewayErrorDetails(payload),
      }
    );
  }
  const parsed = ExtractTocWithLlmResultSchema.safeParse(payload);
  if (!parsed.success) throw new GatewayRequestError('目录返回缺少有效身份、层级或页码，请重新识别', { code: 'E_LLM_SCHEMA_INVALID' });
  return parsed.data;
}

export function useExtractTocWithLlmMutation(userId = DEFAULT_USER_ID) {
  return useMutation({
    mutationFn: (vars: ExtractTocWithLlmVars) => requestExtractTocWithLlm(userId, vars),
    onError: (e) => {
      logger.debug('[useExtractTocWithLlmMutation] failed', e);
    },
  });
}

