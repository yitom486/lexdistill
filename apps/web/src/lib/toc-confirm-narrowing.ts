import {
  TOC_CONFIRM_MAX_PAGES,
  TOC_REVIEW_MAX_PAGES_UI,
  type TocBaselineData,
  type TocBaselineEntry,
  type TocDiscoveryCandidate,
  type TocDiscoveryData,
  type TocDraftConfidence,
  type TocRangeValidation,
  type TocReviewData,
  type TocReviewDiffRow,
  type TocReviewDiffSide,
  type TocReviewDraftEntry,
} from './toc-confirm-types.js';


function parsePositiveInt(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1) return undefined;
  return value;
}

/**
 * 目录确认范围校验（纯函数）：正整数、start ≤ end、最多 30 页。
 * 返回 ok:false 时调用方必须直接展示 message，绝不发请求。
 */
export function validateTocConfirmRange(startText: string, endText: string): TocRangeValidation {
  const from = parsePositiveInt(startText);
  const to = parsePositiveInt(endText);
  if (from === undefined || to === undefined) {
    return { ok: false, message: '请填写正整数页码（起始页与结束页都要填）' };
  }
  if (from > to) {
    return { ok: false, message: '起始页不能大于结束页' };
  }
  if (to - from + 1 > TOC_CONFIRM_MAX_PAGES) {
    return {
      ok: false,
      message: `一次最多确认 ${TOC_CONFIRM_MAX_PAGES} 页（当前 ${to - from + 1} 页），请缩小范围`,
    };
  }
  return { ok: true, from, to };
}

/** AI 审核可用性（纯函数）：范围合法且 ≤ 8 页；更大范围请先做基线再分段审核。 */
export function canRequestTocReview(from: number, to: number): boolean {
  return (
    Number.isSafeInteger(from) &&
    Number.isSafeInteger(to) &&
    from >= 1 &&
    to >= from &&
    to - from + 1 <= TOC_REVIEW_MAX_PAGES_UI
  );
}

export type TocRequestDecision =
  | { ok: true; from: number; to: number }
  | { ok: false; message: string };

/**
 * 提取守门（纯函数）：无源 / 范围非法（含超 30 页）一律 ok:false，
 * 调用方此时必须直接展示 message，绝不发请求。
 */
export function decideExtractRequest(
  hasSource: boolean,
  startText: string,
  endText: string
): TocRequestDecision {
  if (!hasSource) return { ok: false, message: '先选择 PDF 文件或填写本机路径' };
  return validateTocConfirmRange(startText, endText);
}

/**
 * 审核守门（纯函数）：无源 / 无基线 / embedded / 范围非法 / 超 8 页一律 ok:false。
 * embedded=true 时明确拒绝触发 AI（不需要 AI 审核）。
 * P3.2A thin/empty 一律放行：证据是否充足由服务端 reviewable 门判定，前端不猜
 * （证据不足服务端会返回可读错误，零模型调用）。
 */
export function decideReviewRequest(
  hasSource: boolean,
  startText: string,
  endText: string,
  baseline: { embedded: boolean } | null
): TocRequestDecision {
  if (!hasSource) return { ok: false, message: '先选择 PDF 文件或填写本机路径' };
  if (!baseline) return { ok: false, message: '先提取目录基线' };
  if (baseline.embedded) return { ok: false, message: '原生目录可用，无需 AI 审核' };
  const range = validateTocConfirmRange(startText, endText);
  if (!range.ok) return range;
  if (!canRequestTocReview(range.from, range.to)) {
    return { ok: false, message: `AI 审核单次最多 ${TOC_REVIEW_MAX_PAGES_UI} 页，请缩小范围或只看基线` };
  }
  return { ok: true, from: range.from, to: range.to };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function narrowCandidate(value: unknown): TocDiscoveryCandidate | null {
  if (!isRecord(value)) return null;
  const { fromPage, toPage, score } = value;
  if (typeof fromPage !== 'number' || typeof toPage !== 'number' || typeof score !== 'number') return null;
  if (!Number.isSafeInteger(fromPage) || !Number.isSafeInteger(toPage) || !Number.isFinite(score)) return null;
  if (fromPage < 1 || toPage < fromPage) return null;
  return { fromPage, toPage, score };
}

/** discover-toc 负载收窄（纯函数）：形状不对返回 null（调用方转中性错误，不崩溃）。 */
export function narrowTocDiscovery(payload: unknown): TocDiscoveryData | null {
  if (!isRecord(payload)) return null;
  const { status, candidates, pageCount, pagesScanned, embedded } = payload;
  if (status !== 'found' && status !== 'ambiguous' && status !== 'not-found') return null;
  if (!Array.isArray(candidates) || typeof pageCount !== 'number' || !Number.isSafeInteger(pageCount)) return null;
  if (!Array.isArray(pagesScanned)) return null;
  const narrowed: TocDiscoveryCandidate[] = [];
  for (const item of candidates) {
    const candidate = narrowCandidate(item);
    if (!candidate) return null;
    narrowed.push(candidate);
  }
  if (status === 'found' && narrowed.length !== 1) return null;
  if (status === 'ambiguous' && narrowed.length < 2) return null;
  if (status === 'not-found' && narrowed.length !== 0) return null;
  const qualityRaw = (payload as { outlineQuality?: unknown }).outlineQuality;
  const outlineQuality: TocDiscoveryData['outlineQuality'] =
    qualityRaw === 'usable' || qualityRaw === 'unusable' || qualityRaw === 'none'
      ? qualityRaw
      : embedded === true
        ? 'usable'
        : 'none';
  return { status, candidates: narrowed, pageCount, pagesScannedCount: pagesScanned.length, embedded: embedded === true, outlineQuality };
}

function narrowBaselineEntry(value: unknown): TocBaselineEntry | null {
  if (!isRecord(value)) return null;
  const { title, printedPage, level, source, kind } = value;
  if (typeof title !== 'string' || !title) return null;
  if (typeof printedPage !== 'number' || !Number.isSafeInteger(printedPage) || printedPage < 1) return null;
  if (typeof level !== 'number' || !Number.isSafeInteger(level) || level < 1) return null;
  // 旧网关兼容：geometry→geometry-block、text/table→text-fallback（混合部署不断线）。
  const mappedSource =
    source === 'geometry' || source === 'geometry-block'
      ? 'geometry-block'
      : source === 'text' || source === 'table' || source === 'text-fallback'
        ? 'text-fallback'
        : null;
  if (!mappedSource) return null;
  if (kind !== 'lesson' && kind !== 'section') return null;
  return { title, printedPage, level, source: mappedSource, kind };
}

function narrowRange(value: unknown): { fromPage: number; toPage: number } | null {
  if (!isRecord(value)) return null;
  const { fromPage, toPage } = value;
  if (typeof fromPage !== 'number' || typeof toPage !== 'number') return null;
  if (!Number.isSafeInteger(fromPage) || !Number.isSafeInteger(toPage)) return null;
  if (fromPage < 1 || toPage < fromPage) return null;
  return { fromPage, toPage };
}

/** extract-toc 负载收窄（纯函数）。 */
export function narrowTocBaseline(payload: unknown): TocBaselineData | null {
  if (!isRecord(payload)) return null;
  const { status, range, pageCount, entries, diagnostics, embedded } = payload;
  if (status !== 'ok' && status !== 'empty') return null;
  const narrowedRange = narrowRange(range);
  if (!narrowedRange || typeof pageCount !== 'number' || !Number.isSafeInteger(pageCount)) return null;
  if (!Array.isArray(entries) || !isRecord(diagnostics)) return null;
  const narrowedEntries: TocBaselineEntry[] = [];
  for (const item of entries) {
    const entry = narrowBaselineEntry(item);
    if (!entry) return null;
    narrowedEntries.push(entry);
  }
  const counts = ['pagesRequested', 'pagesOcr', 'linesConsidered', 'linesDroppedWash', 'entriesAccepted', 'entriesRejected'].map(
    (key) => (diagnostics as Record<string, unknown>)[key]
  );
  if (counts.some((c) => typeof c !== 'number' || !Number.isSafeInteger(c))) return null;
  const [pagesRequested, pagesOcr, linesConsidered, linesDroppedWash, entriesAccepted, entriesRejected] = counts as [
    number, number, number, number, number, number,
  ];
  const badTitleRaw = (diagnostics as Record<string, unknown>).badTitle;
  const badTitle = typeof badTitleRaw === 'number' && Number.isSafeInteger(badTitleRaw) && badTitleRaw >= 0 ? badTitleRaw : 0;
  // P3.2B 新增计数缺席（旧网关）回填 0；非法值同样回填 0（只读展示，不影响守门）。
  const extra = (key: 'entriesFromBlocks' | 'unresolvedBlocks'): number => {
    const raw = (diagnostics as Record<string, unknown>)[key];
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
  };
  const entriesFromBlocks = extra('entriesFromBlocks');
  const unresolvedBlocks = extra('unresolvedBlocks');
  // verdict 缺席（旧网关）按条数回填；非法值回填 none→按规则重算
  const verdictRaw = (payload as Record<string, unknown>).verdict;
  const verdict: TocBaselineData['verdict'] =
    verdictRaw === 'usable' || verdictRaw === 'thin' || verdictRaw === 'empty'
      ? verdictRaw
      : narrowedEntries.length === 0
        ? 'empty'
        : narrowedEntries.length < 2
          ? 'thin'
          : 'usable';
  // pageEvidence 缺席回填 []；逐项收窄（page 正整数 + excerpt 字符串，上限 4k 防刷屏）
  const pageEvidence: TocBaselineData['pageEvidence'] = [];
  const evidenceRaw = (payload as Record<string, unknown>).pageEvidence;
  if (evidenceRaw !== undefined) {
    if (!Array.isArray(evidenceRaw)) return null;
    for (const item of evidenceRaw) {
      if (!isRecord(item)) return null;
      const { page, excerpt } = item;
      if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) return null;
      if (typeof excerpt !== 'string' || excerpt.length > 4096) return null;
      pageEvidence.push({ page, excerpt });
    }
  }
  return {
    status,
    verdict,
    range: narrowedRange,
    pageCount,
    entries: narrowedEntries,
    diagnostics: { pagesRequested, pagesOcr, linesConsidered, linesDroppedWash, entriesAccepted, entriesRejected, badTitle, entriesFromBlocks, unresolvedBlocks },
    pageEvidence,
    embedded: embedded === true,
  };
}

function narrowDraftEntry(value: unknown, fallbackId: string): TocReviewDraftEntry | null {
  if (!isRecord(value)) return null;
  const { entryId, title, printedPage, level, kind, confidence, needsReview } = value;
  if (typeof title !== 'string' || !title) return null;
  if (typeof printedPage !== 'number' || !Number.isSafeInteger(printedPage) || printedPage < 1) return null;
  if (level !== 1 && level !== 2) return null;
  if (kind !== 'lesson' && kind !== 'section') return null;
  // confidence：新契约可为 null（OCR 保留行）；旧网关恒有值；非法值收敛为 null 不整包丢弃。
  const narrowedConfidence: TocDraftConfidence | null =
    confidence === 'high' || confidence === 'medium' || confidence === 'low' ? confidence : null;
  return {
    entryId: typeof entryId === 'string' && entryId ? entryId : fallbackId,
    title,
    printedPage,
    level,
    kind,
    confidence: narrowedConfidence,
    needsReview: needsReview === true,
  };
}

function narrowDiffSide(value: unknown): TocReviewDiffSide | null {
  if (!isRecord(value)) return null;
  const { title, printedPage, level, kind, confidence } = value;
  if (typeof title !== 'string' || !title) return null;
  if (typeof printedPage !== 'number' || !Number.isSafeInteger(printedPage) || printedPage < 1) return null;
  if (level !== 1 && level !== 2) return null;
  if (kind !== 'lesson' && kind !== 'section') return null;
  return {
    title,
    printedPage,
    level,
    kind,
    confidence: confidence === 'high' || confidence === 'medium' || confidence === 'low' ? confidence : null,
  };
}

function narrowDiffRow(value: unknown): TocReviewDiffRow | null {
  if (!isRecord(value)) return null;
  const { entryId, change, before, after, reason, needsReview } = value;
  if (typeof entryId !== 'string' || !entryId) return null;
  if (change !== 'keep' && change !== 'add' && change !== 'update' && change !== 'remove') return null;
  let narrowedBefore: TocReviewDiffSide | null = null;
  if (before !== null && before !== undefined) {
    narrowedBefore = narrowDiffSide(before);
    if (!narrowedBefore) return null;
  }
  let narrowedAfter: TocReviewDiffSide | null = null;
  if (after !== null && after !== undefined) {
    narrowedAfter = narrowDiffSide(after);
    if (!narrowedAfter) return null;
  }
  return {
    entryId,
    change,
    before: narrowedBefore,
    after: narrowedAfter,
    reason: typeof reason === 'string' && reason ? reason : null,
    needsReview: needsReview === true,
  };
}

/** review-toc 负载收窄（纯函数；draft 为 null 仅 embedded 时合法）。 */
export function narrowTocReview(payload: unknown): TocReviewData | null {
  if (!isRecord(payload)) return null;
  const { embedded, range, pageCount, baseline, draft, diagnostics } = payload;
  const narrowedRange = narrowRange(range);
  if (!narrowedRange || typeof pageCount !== 'number' || !Number.isSafeInteger(pageCount)) return null;
  const narrowedBaseline = narrowTocBaseline(baseline);
  if (!narrowedBaseline || !isRecord(diagnostics)) return null;
  const diagCounts = ['pagesRequested', 'pagesRendered', 'baselineEntries', 'draftEntries'].map(
    (key) => (diagnostics as Record<string, unknown>)[key]
  );
  if (diagCounts.some((c) => typeof c !== 'number' || !Number.isSafeInteger(c))) return null;
  const [pagesRequested, pagesRendered, baselineEntries, draftEntries] = diagCounts as [number, number, number, number];
  // reviewStatus 缺席（旧网关）回填 ok；reviewError 缺席回填 null
  const statusRaw = (payload as Record<string, unknown>).reviewStatus;
  const reviewStatus: TocReviewData['reviewStatus'] = statusRaw === 'unavailable' ? 'unavailable' : 'ok';
  let reviewError: TocReviewData['reviewError'] = null;
  const errorRaw = (payload as Record<string, unknown>).reviewError;
  if (errorRaw !== undefined && errorRaw !== null) {
    if (!isRecord(errorRaw) || typeof errorRaw.code !== 'string' || !errorRaw.code || typeof errorRaw.userMessage !== 'string' || !errorRaw.userMessage) {
      return null;
    }
    reviewError = { code: errorRaw.code, userMessage: errorRaw.userMessage };
  }
  if (embedded === true) {
    if (draft !== null) return null;
    return {
      embedded: true,
      range: narrowedRange,
      pageCount,
      baseline: narrowedBaseline,
      draft: null,
      reviewStatus,
      reviewError,
      diagnostics: { pagesRequested, pagesRendered, baselineEntries, draftEntries },
    };
  }
  if (draft === null) {
    // P3.1B unavailable 态：draft 为 null 合法（基线保留可编辑）；其他情况仍拒绝。
    if (reviewStatus !== 'unavailable') return null;
    return {
      embedded: false,
      range: narrowedRange,
      pageCount,
      baseline: narrowedBaseline,
      draft: null,
      reviewStatus,
      reviewError,
      diagnostics: { pagesRequested, pagesRendered, baselineEntries, draftEntries },
    };
  }
  if (!isRecord(draft) || !Array.isArray(draft.entries) || !Array.isArray(draft.warnings)) return null;  const entries: TocReviewDraftEntry[] = [];
  for (let index = 0; index < draft.entries.length; index++) {
    const entry = narrowDraftEntry(draft.entries[index], `draft-${index}`);
    if (!entry) return null;
    entries.push(entry);
  }
  const warnings: string[] = [];
  for (const item of draft.warnings) {
    if (typeof item !== 'string') return null;
    warnings.push(item);
  }
  // diff 缺席（旧网关）回填 []；存在则逐行收窄（坏行整包拒绝，与条目同口径）。
  const diff: TocReviewDiffRow[] = [];
  const diffRaw = (draft as Record<string, unknown>).diff;
  if (diffRaw !== undefined) {
    if (!Array.isArray(diffRaw)) return null;
    for (const item of diffRaw) {
      const row = narrowDiffRow(item);
      if (!row) return null;
      diff.push(row);
    }
  }
  return {
    embedded: false,
    range: narrowedRange,
    pageCount,
    baseline: narrowedBaseline,
    draft: { entries, warnings, diff },
    reviewStatus,
    reviewError,
    diagnostics: { pagesRequested, pagesRendered, baselineEntries, draftEntries },
  };
}

/** 本地可编辑条目（仅浏览器 state；key 为行号派生，不做持久化 id）。 */
