import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { logger } from '@lexdistill/shared';
import { TocEntrySchema, planTextbookTasks } from '@lexdistill/document-model';
import { apiClient, GATEWAY_BASE_URL } from '../lib/api-client.js';
import { GatewayRequestError, readGatewayUserMessage } from '../lib/gateway-error.js';
import { tocCandidatesFromEntries, type TocRecognitionCandidate } from '../lib/toc-recognition.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';
import { usesLocalReview } from '../platform/local-review.js';
import { textbookRequest } from '../platform/textbook-request.js';
import { fetchPdfGateway } from './textbook-gateway.js';

export interface RawDocumentSummary {
  id: string;
  userId: string;
  title: string;
  sourceKind: string;
  language: string;
  content: string;
  sourcePublisher?: string | null;
  sourceUrl?: string | null;
  astJson?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TextbookLessonSlotItem {
  documentId: string;
  lessonId: string;
  lessonNumber: number;
  title: string;
  sortOrder: number;
  kind: string;
  parentId: string | null;
  startPage: number | null;
  endPage: number | null;
  status: string;
  hasPassage: boolean;
  hasPreview: boolean;
  hasSummary: boolean;
  tocEntries?: import('@lexdistill/document-model').TocEntry[];
}

/** 查询指定文档已建立的教材章节列表（documents.chapters_json） */
const LessonSlotsResponseSchema = z.object({ slots: z.array(z.object({
  documentId: z.string(), lessonId: z.string(), lessonNumber: z.number(), title: z.string(),
  sortOrder: z.number(), kind: z.string(), parentId: z.string().nullable(),
  startPage: z.number().int().positive().nullable(), endPage: z.number().int().positive().nullable(),
  status: z.string(), hasPassage: z.boolean(), hasPreview: z.boolean(), hasSummary: z.boolean(),
  tocEntries: z.array(TocEntrySchema).min(1).optional(),
})) });

async function gatewaySlots(userId: string, documentId: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetchPdfGateway(
    `${GATEWAY_BASE_URL}/api/documents/${encodeURIComponent(userId)}/textbook-lessons/${encodeURIComponent(documentId)}`,
    { signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) }
  );
  const payload: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new GatewayRequestError(readGatewayUserMessage(payload, '教材目录读取失败，请重试'));
  return payload;
}

export function useTextbookLessonSlotsQuery(documentId: string | undefined, userId = DEFAULT_USER_ID) {
  const local = usesLocalReview(userId);
  return useQuery<TextbookLessonSlotItem[]>({
    ...(local && { networkMode: 'always', retry: false } as const),
    queryKey: [...QUERY_KEYS.TEXTBOOKS, userId, documentId ?? '', 'slots'],
    enabled: Boolean(documentId),
    queryFn: async ({ signal }) => {
      if (!documentId) return [];
      const payload = local
        ? await textbookRequest({ kind: 'slots', documentId })
        : await gatewaySlots(userId, documentId, signal);
      const parsed = LessonSlotsResponseSchema.safeParse(payload);
      if (!parsed.success || parsed.data.slots.some(slot => slot.documentId !== documentId)) {
        throw new GatewayRequestError('教材目录与当前文档不符或数据不完整，请重新检测');
      }
      return parsed.data.slots.map(({ tocEntries, ...slot }) => ({ ...slot, ...(tocEntries ? { tocEntries } : {}) }));
    },
    staleTime: 1000 * 60 * 2,
  });
}

const progressTask = z.object({
  lessonId: z.string().min(1), title: z.string().min(1), status: z.enum(['pending', 'ready', 'failed']),
  startPage: z.number().int().positive().nullable(), endPage: z.number().int().positive().nullable(),
}).strict();
type ProgressTask = Pick<TextbookLessonSlotItem, 'lessonId' | 'title' | 'startPage' | 'endPage' | 'status'>;

export function useTextbookProgressQuery(documentId: string, userId: string, jobId: string) {
  const local = usesLocalReview(userId);
  return useQuery<ProgressTask[]>({
    ...(local && { networkMode: 'always', retry: false } as const),
    queryKey: [...QUERY_KEYS.TEXTBOOKS, userId, documentId, 'progress', jobId],
    enabled: !!documentId && !!jobId,
    queryFn: async ({ signal }) => {
      if (local) {
        const result = z.object({documentId: z.literal(documentId), tasks: progressTask.array()}).strict()
          .safeParse(await textbookRequest({kind:'importProgress',documentId}));
        if (!result.success || new Set(result.data.tasks.map(t => t.lessonId)).size !== result.data.tasks.length) {
          throw new GatewayRequestError('章节进度与当前教材不符或数据不完整。');
        }
        return result.data.tasks;
      }
      const { slots } = LessonSlotsResponseSchema.parse(await gatewaySlots(userId, documentId, signal));
      if (slots.some(row => row.documentId !== documentId)) throw new GatewayRequestError('章节进度与当前教材不符。');
      if (!slots.length) return [];
      const tasks = planTextbookTasks(slots.map(slot => ({ ...slot, id:slot.lessonId, level:slot.kind })));
      if (!tasks.ok) throw tasks.error;
      return tasks.value.map(t => t.root);
    },
  });
}

/** 将已入库教材槽位转换为目录候选（可直接复用，免去大模型重复抽取） */
export function lessonSlotsToTocCandidates(slots: TextbookLessonSlotItem[]): TocRecognitionCandidate[] {
  const seen = new Set<string>();
  const raw = slots.flatMap((s, idx): TocRecognitionCandidate[] => s.tocEntries
    ? tocCandidatesFromEntries(s.tocEntries, 'physical')
    : [{
    key: s.lessonId || `slot-${idx + 1}`,
    title: s.title,
    printedPage: '',
    level: s.parentId ? 2 : 1,
    kind: (s.kind === 'chapter' || s.kind === 'section' ? 'section' : 'lesson') as 'section' | 'lesson',
    ...(s.kind === 'unit' || s.kind === 'chapter' || s.kind === 'lesson' || s.kind === 'section' ? { directoryLevel: s.kind } : {}),
    confidence: 'high' as const,
    ...(typeof s.startPage === 'number' && Number.isFinite(s.startPage)
      ? { physicalPage: s.startPage }
      : {}),
    ...(s.endPage !== null ? { endPage: s.endPage } : {}),
    ...(s.parentId ? { parentId: s.parentId } : {}),
  }]);

  return raw.filter(item => {
    if (seen.has(item.key)) return false;
    seen.add(item.key);
    return true;
  });
}

/**
 * 通用文本特征词元提取（纯无状态函数，零业务/领域硬编码）
 * 1. 过滤常见文件包装杂质（如扩展名、下载站标记等）；
 * 2. 提取字母数字词元（>=2 字符）；
 * 3. 提取 CJK 连续语素及 2-gram 切片；
 */
export function extractGenericSearchTokens(text: string): string[] {
  if (!text) return [];
  const clean = text
    .replace(/\.[^/.]+$/, '')
    .replace(/\b(?:z-library|zlib|libgen|download|scan|ocr|v\d+|p\d+)\b/gi, '')
    .replace(/[\s\-_（）()【】\[\]第册卷·.,:;!?，。、！？/\\~`@#$%^&*+=|<>]/g, ' ')
    .trim();

  const tokens: string[] = [];
  const alphaNums = clean.match(/[a-zA-Z0-9]{2,}/g);
  if (alphaNums) {
    tokens.push(...alphaNums.map((t) => t.toLowerCase()));
  }
  const cjkMatches = clean.match(/[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]{2,}/g);
  if (cjkMatches) {
    for (const segment of cjkMatches) {
      tokens.push(segment.toLowerCase());
      if (segment.length > 2) {
        for (let i = 0; i <= segment.length - 2; i++) {
          tokens.push(segment.substring(i, i + 2).toLowerCase());
        }
      }
    }
  }
  return Array.from(new Set(tokens));
}

/**
 * 通用动态教材与大纲匹配（纯信息检索算法，无任何特定书名硬编码）
 * 匹配优先级：
 * 1. 标题或 ID 严格一致 (100)
 * 2. 规范化去标点后标题完全一致 (80)
 * 3. 标题子串互为前缀/包含 (65)
 * 4. 标题与文档正文底稿通用 Token 交集加权匹配 (基于词元重合度，动态打分)
 */
export function findMatchingDocuments(
  docTitle: string,
  documents: RawDocumentSummary[]
): RawDocumentSummary[] {
  if (!docTitle.trim() || documents.length === 0) return [];
  const clean = docTitle.trim().toLowerCase();
  const normalize = (s: string) => s.replace(/[\s\-_（）()【】\[\]第册卷·]/g, '').toLowerCase();
  const cleanNorm = normalize(docTitle);

  const queryTokens = extractGenericSearchTokens(docTitle);
  const scored: Array<{ doc: RawDocumentSummary; score: number }> = [];

  for (const d of documents) {
    const dTitle = d.title.trim().toLowerCase();
    const dNorm = normalize(d.title);
    let score = 0;

    if (dTitle === clean || d.id.toLowerCase() === clean) {
      score = 100;
    } else if (cleanNorm.length >= 2 && dNorm === cleanNorm) {
      score = 80;
    } else if (cleanNorm.length >= 2 && (dNorm.includes(cleanNorm) || cleanNorm.includes(dNorm))) {
      score = 65;
    } else if (clean.length >= 3 && (dTitle.includes(clean) || clean.includes(dTitle))) {
      score = 60;
    } else if (queryTokens.length > 0) {
      // 动态比对该文档已存的内容底稿、标题、以及元数据
      const targetCorpus = `${d.title} ${d.content ?? ''} ${d.sourcePublisher ?? ''}`.toLowerCase();
      let matchCount = 0;
      for (const token of queryTokens) {
        if (targetCorpus.includes(token)) {
          matchCount++;
        }
      }
      // 阈值保护：至少命中 2 个特征 token 且重合率 >= 20%，防止因单个通用词（如“教材/书”）发生误判
      const minRequired = queryTokens.length >= 3 ? 2 : 1;
      const ratio = matchCount / queryTokens.length;
      if (matchCount >= minRequired && ratio >= 0.2) {
        score = Math.round(ratio * 55);
      }
    }

    if (score > 0) {
      // 用户本地导入的自备资料优先于通用系统内置样例
      if (d.sourceKind === 'user_import') score += 5;
      scored.push({ doc: d, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.doc);
}

/** 从文档标题或文件名中查找最匹配的本地教材 */
export function findMatchingDocument(
  docTitle: string,
  documents: RawDocumentSummary[]
): RawDocumentSummary | null {
  const matches = findMatchingDocuments(docTitle, documents);
  return matches[0] ?? null;
}




