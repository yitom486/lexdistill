import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { logger } from '@lexdistill/shared';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import {
  TocEntrySchema,
  SmartOutlineSchema,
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
import { usesLocalReview } from '../platform/local-review.js';
import { curriculumOptions } from '../platform/curriculum.js';
import { localInspectTextbook } from '../platform/textbook-inspection.js';
import { saveLocalOutline } from '../platform/textbook-outline.js';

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

export async function requestInspectTextbookImport(vars: InspectTextbookImportVars, signal?: AbortSignal): Promise<TextbookInspectionResult> {
  return (await inspectWithId(vars, signal)).data;
}

async function inspectWithId({ userId = DEFAULT_USER_ID, filename, filePath }: InspectTextbookImportVars, signal?: AbortSignal):
  Promise<{ data: TextbookInspectionResult; inspectionId?: string }> {
  if (usesLocalReview(userId)) {
    if (!filename.trim() || !filePath.trim()) throw new GatewayRequestError('请先选择本地 PDF 教材');
    return localInspectTextbook(filePath, signal);
  }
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
  return { data: parsed.data };
}

export function useTextbookImportInspectionQuery(vars: InspectTextbookImportVars | undefined) {
  return useQuery({
    queryKey: [...QUERY_KEYS.TEXTBOOKS, vars?.userId ?? DEFAULT_USER_ID, 'inspection', vars?.filePath ?? '', vars?.filename ?? ''],
    ...(usesLocalReview(vars?.userId ?? DEFAULT_USER_ID) && curriculumOptions),
    enabled: Boolean(vars?.filename),
    queryFn: async ({ signal }) => {
      if (!vars) throw new GatewayRequestError('请先选择教材文件');
      const { data, inspectionId } = await inspectWithId(vars, AbortSignal.any([signal, AbortSignal.timeout(60_000)]));
      return { ...data, inspectionId };
    },
    staleTime: 0,
  });
}

export function useSaveTextbookOutlineMutation(userId = DEFAULT_USER_ID, inspectionId?: string) {
  const queryClient = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    ...(local && curriculumOptions),
    mutationFn: async (vars: SaveTextbookOutlineRequest) => {
      if (local) return saveLocalOutline(vars, inspectionId);
      const response = await fetchPdfGateway(`${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-outline`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(vars.traceId ? { 'X-Textbook-Trace': vars.traceId } : {}) }, body: JSON.stringify(vars),
        signal: AbortSignal.timeout(60_000),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new GatewayRequestError(readGatewayUserMessage(payload, '目录保存失败，请重试'), { code: readGatewayErrorCode(payload) });
      const parsed = SaveTextbookOutlineResultSchema.safeParse(payload);
      if (!parsed.success) throw new GatewayRequestError('目录保存回执不完整，请重新检测');
      return { ...parsed.data, warning: null };
    },
    onSuccess: (saved, vars) => {
      if (local) {
        void queryClient.invalidateQueries({ queryKey: ['saved-import-history', userId, saved.documentId] });
        if (vars.traceId) void queryClient.invalidateQueries({ queryKey: ['textbook-import-monitor', userId, vars.traceId], exact: true });
      }
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TEXTBOOKS });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DOCUMENTS });
    },
  });
}

export interface ExtractTocWithLlmVars {
  smart?: boolean;
  timeouts?: Pick<TextbookPipelineSettings, 'firstResponseTimeoutMs' | 'stallTimeoutMs' | 'wallTimeoutMs'>;
  signal?: AbortSignal;
  traceId?: string;
  filePath?: string;
  file?: File;
  startPage?: number;
  endPage?: number;
  title?: string;
  language?: string;
  model?: string;
  effort?: string;
  /** Agent 运行时 id（缺席走默认 codex-native；指名即走该运行时池） */
  runtimeId?: string;
}

const ExtractTocWithLlmResultSchema = z.object({ smart: SmartOutlineSchema.optional(), title: z.string().optional(), entries: z.array(TocEntrySchema), tocEndPage: z.number().int().positive(), pageOffset: z.number().int().optional() });
export type ExtractTocWithLlmResult = z.infer<typeof ExtractTocWithLlmResultSchema>;

export async function requestExtractTocWithLlm(
  userId: string,
  vars: ExtractTocWithLlmVars
): Promise<ExtractTocWithLlmResult> {
  const url = `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/extract-toc-llm${vars.smart ? '?smart=1' : ''}`;
  let res: Response;
  if (vars.file) {
    const fd = new FormData();
    fd.append('file', vars.file);
    if (vars.timeouts) fd.append('timeouts', JSON.stringify(vars.timeouts));
    if (vars.startPage !== undefined) fd.append('startPage', String(vars.startPage));
    if (vars.endPage !== undefined) fd.append('endPage', String(vars.endPage));
    if (vars.title) fd.append('title', vars.title);
    if (vars.language) fd.append('language', vars.language);
    if (vars.model) fd.append('model', vars.model);
    if (vars.effort) fd.append('effort', vars.effort);
    if (vars.runtimeId) fd.append('runtimeId', vars.runtimeId);
    res = await fetchPdfGateway(url, { method: 'POST', body: fd, ...(vars.signal ? { signal: vars.signal } : {}), ...(vars.traceId ? { headers: { 'X-Textbook-Trace': vars.traceId } } : {}) });
  } else {
    res = await fetchPdfGateway(url, {
      method: 'POST',
      ...(vars.signal ? { signal: vars.signal } : {}),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filePath: vars.filePath,
        timeouts: vars.timeouts,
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
    mutationFn: (vars: ExtractTocWithLlmVars) => {
      const { firstResponseTimeoutMs, stallTimeoutMs, wallTimeoutMs } = usePreferencesStore.getState().pipelineSettings;
      return requestExtractTocWithLlm(userId, { timeouts: { firstResponseTimeoutMs, stallTimeoutMs, wallTimeoutMs }, ...vars });
    },
    onError: (e) => {
      logger.debug('[useExtractTocWithLlmMutation] failed', e);
    },
  });
}

