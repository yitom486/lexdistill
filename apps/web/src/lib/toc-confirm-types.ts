/**
 * CMD-LINGUA-P4C：目录确认流程纯逻辑（无 React、无 fetch、无存储）。
 *
 * - 范围校验：正整数、start ≤ end、extract/基线最多 30 页，AI 审核最多 8 页；
 *   超限一律在前端拦下，绝不发请求（后端仍是最终事实源）。
 * - 后端负载收窄：discover/extract/review 三个只读端点的 unknown JSON → 强类型或 null。
 * - 确认状态机：reducer 持有纯 UI 状态（选中候选、采纳来源、本地编辑、已确认），
 *   不落 localStorage、不调任何写接口；刷新/重挂载即回到初始态。
 */

/** extract-toc / 目录基线单次上限（页；与网关 TOC_BASELINE_MAX_PAGES 同值，前端镜像）。 */
export const TOC_CONFIRM_MAX_PAGES = 30;

/** review-toc / AI 审核单次上限（页；与网关 TOC_REVIEW_MAX_PAGES 同值，前端镜像）。 */
export const TOC_REVIEW_MAX_PAGES_UI = 8;

export interface TocDiscoveryCandidate {
  fromPage: number;
  toPage: number;
  score: number;
}

export type TocDiscoveryStatus = 'found' | 'ambiguous' | 'not-found';

export interface TocDiscoveryData {
  status: TocDiscoveryStatus;
  candidates: TocDiscoveryCandidate[];
  pageCount: number;
  /** 实际看过的前窗页数（展示用计数，不含页码明细）。 */
  pagesScannedCount: number;
  embedded: boolean;
  /**
   * CMD-LINGUA-P2.2 内嵌目录质量：unusable =“有书签但不足以构成教材目录，
   * 已回退 OCR”，UI 据此解释（旧网关无此字段时按 embedded 回填）。
   */
  outlineQuality: 'none' | 'usable' | 'unusable';
}

export type TocBaselineEntryKind = 'lesson' | 'section';
/** P3.2B 条目来源三态（与网关一致；旧网关 geometry/table 在收窄时映射）。 */
export type TocBaselineEntrySource = 'geometry-block' | 'text-fallback';

export interface TocBaselineEntry {
  title: string;
  printedPage: number;
  level: number;
  source: TocBaselineEntrySource;
  kind: TocBaselineEntryKind;
}

export interface TocBaselineData {
  status: 'ok' | 'empty';
  /** P3.1B 质量 verdict（usable/thin/empty；旧网关缺席按条数回填）。 */
  verdict: 'usable' | 'thin' | 'empty';
  range: { fromPage: number; toPage: number };
  pageCount: number;
  entries: TocBaselineEntry[];
  diagnostics: {
    pagesRequested: number;
    pagesOcr: number;
    linesConsidered: number;
    linesDroppedWash: number;
    entriesAccepted: number;
    entriesRejected: number;
    /** 无语义标题被拒行数（缺席回填 0）。 */
    badTitle: number;
    /** 版式块产出条目数（旧网关缺席回填 0）。 */
    entriesFromBlocks: number;
    /** 版式块未定位标题数（旧网关缺席回填 0）。 */
    unresolvedBlocks: number;
  };
  /** 每页受限 OCR 证据（只读展示；缺席回填 []）。 */
  pageEvidence: Array<{ page: number; excerpt: string }>;
  embedded: boolean;
}

export type TocDraftConfidence = 'high' | 'medium' | 'low';

export interface TocReviewDraftEntry {
  /** 条目 id（基线 b{index} / 新增 n{counter}；旧网关缺席时按下标回填）。 */
  entryId: string;
  title: string;
  printedPage: number;
  level: 1 | 2;
  kind: TocBaselineEntryKind;
  /** AI 置信度；null = OCR 原文保留、未经 AI 判定（展示为“—”）。 */
  confidence: TocDraftConfidence | null;
  needsReview: boolean;
}

export interface TocReviewDiffSide {
  title: string;
  printedPage: number;
  level: 1 | 2;
  kind: TocBaselineEntryKind;
  confidence: TocDraftConfidence | null;
}

export type TocReviewDiffChange = 'keep' | 'add' | 'update' | 'remove';

export interface TocReviewDiffRow {
  entryId: string;
  change: TocReviewDiffChange;
  before: TocReviewDiffSide | null;
  after: TocReviewDiffSide | null;
  reason: string | null;
  needsReview: boolean;
}

export interface TocReviewDraft {
  entries: TocReviewDraftEntry[];
  warnings: string[];
  /** 按 entryId 对齐的 diff（旧网关缺席回填 []）。 */
  diff: TocReviewDiffRow[];
}

export interface TocReviewData {
  embedded: boolean;
  range: { fromPage: number; toPage: number };
  pageCount: number;
  baseline: TocBaselineData;
  draft: TocReviewDraft | null;
  /** P3.1B 审核可用态（ok/unavailable；旧网关缺席回填 ok）。 */
  reviewStatus: 'ok' | 'unavailable';
  /** unavailable 时的安全错误（缺席回填 null；永不含模型原文）。 */
  reviewError: { code: string; userMessage: string } | null;
  diagnostics: {
    pagesRequested: number;
    pagesRendered: number;
    baselineEntries: number;
    draftEntries: number;
  };
}

export type TocRangeValidation = { ok: true; from: number; to: number } | { ok: false; message: string };
