import type {
  TocBaselineEntry,
  TocBaselineEntryKind,
  TocDraftConfidence,
  TocDiscoveryCandidate,
  TocReviewDiffRow,
  TocReviewDiffSide,
} from './toc-confirm-types.js';

export interface EditableTocEntry {
  key: string;
  title: string;
  printedPage: string;
  level: number;
  kind: TocBaselineEntryKind;
  confidence: TocDraftConfidence | null;
}

/** diff 侧快照 → 可编辑行（remove 快照展示 / add 回退值用；key 取 entryId）。 */
export function diffSideToEditable(entryId: string, side: TocReviewDiffSide): EditableTocEntry {
  return {
    key: entryId,
    title: side.title,
    printedPage: String(side.printedPage),
    level: side.level === 1 ? 1 : 2,
    kind: side.kind,
    confidence: side.confidence,
  };
}

function baselineEntryToEditable(entryId: string, entry: TocBaselineEntry): EditableTocEntry {
  return {
    key: entryId,
    title: entry.title,
    printedPage: String(entry.printedPage),
    level: entry.level === 1 ? 1 : 2,
    kind: entry.kind,
    confidence: null,
  };
}

/**
 * P3.5-FIX2：编辑行是否实质偏离基线（标题/印刷页/层级/类型任一不同即脏）。
 * 纯函数：父级据此把“已选中但值未变”的 keep 当无操作，把“选中且变脏”的 keep
 * 当人工 update（Dialog 侧编辑即自动标记，此处双保险，绝不静默丢编辑）。
 */
export function isEditedAgainstBaseline(edited: EditableTocEntry, baseline: TocBaselineEntry): boolean {
  return (
    edited.title !== baseline.title ||
    edited.printedPage !== String(baseline.printedPage) ||
    edited.level !== (baseline.level === 1 ? 1 : 2) ||
    edited.kind !== baseline.kind
  );
}

export interface AiAdoptBuildInput {
  baselineEntries: TocBaselineEntry[];
  diff: TocReviewDiffRow[];
  /** 用户在结果 Dialog 内确认的操作 id（entryId 集合）。 */
  selectedIds: string[];
  /** 用户在结果 Dialog 内的当前编辑（entryId → 行）。 */
  editedById: Record<string, EditableTocEntry>;
}

/**
 * P3.5-FIX 父级采用链（纯函数）：以 baseline + 已确认操作构造完整有序 entries。
 * - keep → 基线原值；selected update → 当前编辑覆盖（缺编辑回退草稿 after）；
 *   selected add → 当前编辑插入（缺编辑回退草稿 after）；selected remove → 真正移除；
 * - 未选中操作一律保持基线（update 不覆盖、add 不插入、remove 不移除）；
 * - 顺序跟随 diff 顺序；绝不把 remove 的 diff.before 当作最终 entries；
 * - 未知 id 忽略（fail-closed，不捏造）。
 */
export function buildAiAdoptedEntries(input: AiAdoptBuildInput): EditableTocEntry[] {
  const selected = new Set(input.selectedIds);
  const out: EditableTocEntry[] = [];
  for (const row of input.diff) {
    const baselineMatch = /^b(\d+)$/.exec(row.entryId);
    const baselineEntry =
      baselineMatch === null ? undefined : input.baselineEntries[Number(baselineMatch[1])];
    const isSelected = selected.has(row.entryId);
    if (row.change === 'keep') {
      if (!baselineEntry) continue;
      const edited = input.editedById[row.entryId];
      // P3.5-FIX2：选中且变脏的 keep 视为人工 update（编辑即标记，值进最终 entries）；
      // 选中但未变脏 = 无操作；未选中 = 基线原值。三种情况都不丢编辑、不捏造。
      if (isSelected && edited && isEditedAgainstBaseline(edited, baselineEntry)) {
        out.push({ ...edited, key: row.entryId });
        continue;
      }
      out.push(baselineEntryToEditable(row.entryId, baselineEntry));
      continue;
    }
    if (row.change === 'update') {
      if (!baselineEntry) continue;
      if (!isSelected) {
        out.push(baselineEntryToEditable(row.entryId, baselineEntry));
        continue;
      }
      const edited = input.editedById[row.entryId];
      if (edited) {
        out.push({ ...edited, key: row.entryId });
        continue;
      }
      if (row.after) {
        out.push(diffSideToEditable(row.entryId, row.after));
        continue;
      }
      out.push(baselineEntryToEditable(row.entryId, baselineEntry));
      continue;
    }
    if (row.change === 'add') {
      if (!isSelected) continue;
      const edited = input.editedById[row.entryId];
      if (edited) {
        out.push({ ...edited, key: row.entryId });
        continue;
      }
      if (row.after) out.push(diffSideToEditable(row.entryId, row.after));
      continue;
    }
    // remove：选中才真正移除；未选中保持基线。before 永远只是证据快照，不进 entries。
    if (!isSelected && baselineEntry) {
      out.push(baselineEntryToEditable(row.entryId, baselineEntry));
    }
  }
  return out;
}

export interface TocReviewModelRequest {
  model?: string;
  effort?: string;
}

/** P3.5-FIX2 模型取值模式：跟随已保存偏好 / 强制默认 / 本次显式指定。 */
export type TocReviewModelMode = 'inherit' | 'default' | 'explicit';

export interface TocReviewModelSession {
  model: string;
  modelMode: TocReviewModelMode;
  effort: string;
  effortMode: TocReviewModelMode;
}

/**
 * P3.5-FIX2 配置优先级（纯函数）：inherit-saved / force-default / explicit。
 * - inherit → 用已保存偏好（空则缺席）；
 * - default → 强制默认：绝不回退已保存值，直接缺席；
 * - explicit → 用本次值（空白视为未填，按默认处理，同样缺席）。
 * 双缺席返回 {}（调用方不传，后端走环境变量 > 适配器默认）。
 */
export function resolveTocReviewModelRequest(options: {
  session: TocReviewModelSession;
  saved: TocReviewModelRequest;
}): TocReviewModelRequest {
  const pick = (
    mode: TocReviewModelMode,
    sessionValue: string | undefined,
    savedValue: string | undefined
  ): string | undefined => {
    if (mode === 'default') return undefined;
    if (mode === 'explicit') {
      const text = sessionValue?.trim();
      return text ? text : undefined;
    }
    const saved = savedValue?.trim();
    return saved ? saved : undefined;
  };
  const model = pick(options.session.modelMode, options.session.model, options.saved.model);
  const effort = pick(options.session.effortMode, options.session.effort, options.saved.effort);
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
  };
}

export interface TocRememberConfig {
  remember: boolean;
  model: string;
  modelMode: TocReviewModelMode;
  effort: string;
  effortMode: TocReviewModelMode;
}

/**
 * P3.5-FIX2-A1 remember 写语义（纯函数）：静默覆盖用户偏好是 P1 缺陷。
 * - explicit → 保存本次指定值；
 * - default → 清空已保存值（本次用服务端默认，下次亦然）；
 * - inherit → 缺席：不得写入、不得清空任何既有偏好（返回对象缺该键）。
 * 调用方只写返回对象中出现的键；remember 未勾选返回 {}。
 */
export function resolveRememberWrite(config: TocRememberConfig): { model?: string; effort?: string } {
  if (!config.remember) return {};
  const out: { model?: string; effort?: string } = {};
  if (config.modelMode === 'explicit') out.model = config.model;
  else if (config.modelMode === 'default') out.model = '';
  if (config.effortMode === 'explicit') out.effort = config.effort;
  else if (config.effortMode === 'default') out.effort = '';
  return out;
}

export function toEditableEntries(
  entries: Array<{ title: string; printedPage: number; level: number; kind: TocBaselineEntryKind }>,
  confidences?: Array<TocDraftConfidence | null>
): EditableTocEntry[] {
  return entries.map((entry, index) => ({
    key: `toc-edit-${index}`,
    title: entry.title,
    printedPage: String(entry.printedPage),
    level: entry.level === 1 ? 1 : 2,
    kind: entry.kind,
    confidence: confidences?.[index] ?? null,
  }));
}

export type TocAdoptSource = 'ocr' | 'ai' | 'manual';

/** 确认摘要（纯函数）：只描述本地状态，不触网络，不写存储。 */
export function summarizeConfirmedEntries(
  source: TocAdoptSource,
  range: { fromPage: number; toPage: number },
  entries: EditableTocEntry[]
): string {
  const lessons = entries.filter((e) => e.kind === 'lesson').length;
  const sections = entries.length - lessons;
  const sourceLabel = source === 'ocr' ? 'OCR 基线' : source === 'ai' ? 'AI 草稿' : '手动填写';
  return `已确认${entries.length} 条（${lessons} 课 · ${sections} 节），来源：${sourceLabel}，目录页第 ${range.fromPage}–${range.toPage} 页。`;
}

export interface TocConfirmState {
  /** 用户手选的候选下标；null = 未选（绝不自动选）。 */
  selectedIndex: number | null;
  startText: string;
  endText: string;
  adopted: TocAdoptSource | null;
  editing: boolean;
  editedEntries: EditableTocEntry[];
  confirmed: boolean;
  confirmedSummary: string | null;
}

export const initialTocConfirmState: TocConfirmState = {
  selectedIndex: null,
  startText: '',
  endText: '',
  adopted: null,
  editing: false,
  editedEntries: [],
  confirmed: false,
  confirmedSummary: null,
};

export type TocConfirmAction =
  | { type: 'select-candidate'; index: number; candidate: TocDiscoveryCandidate }
  | { type: 'set-range'; start: string; end: string }
  | { type: 'adopt'; source: TocAdoptSource; entries: EditableTocEntry[] }
  | { type: 'start-manual' }
  | { type: 'add-entry' }
  | { type: 'remove-entry'; key: string }
  | { type: 'start-edit' }
  | { type: 'update-entry'; key: string; patch: Partial<EditableTocEntry> }
  | { type: 'confirm'; range: { fromPage: number; toPage: number } }
  | { type: 'clear-results' }
  | { type: 'reset-flow' };

/** 空白手填行（纯函数）：保守默认 section/2 级，用户逐行改；绝不预填猜测。 */
export function blankEditableEntry(key: string): EditableTocEntry {
  return { key, title: '', printedPage: '', level: 2, kind: 'section', confidence: null };
}

/** 下一个手动行 key（纯函数）：扫描现有 toc-manual-N 取 max+1，不依赖外部计数。 */
export function nextManualKey(entries: readonly { key: string }[]): string {
  let max = -1;
  for (const entry of entries) {
    const match = /^toc-manual-(\d+)$/.exec(entry.key);
    if (match) {
      const n = Number(match[1]);
      if (Number.isSafeInteger(n) && n > max) max = n;
    }
  }
  return `toc-manual-${max + 1}`;
}

/**
 * 确认流程 reducer（纯函数）：选择/采纳/编辑/确认只改本地 state。
 * - select-candidate：下标越界直接忽略（不崩溃、不猜）。
 * - confirm：只生成摘要置 confirmed，不发任何请求（零写的另一半由组件保证：onConfirm 不调 mutation）。
 */
export function tocConfirmReducer(state: TocConfirmState, action: TocConfirmAction): TocConfirmState {
  switch (action.type) {
    case 'select-candidate':
      if (!Number.isSafeInteger(action.index) || action.index < 0) return state;
      return {
        ...state,
        selectedIndex: action.index,
        startText: String(action.candidate.fromPage),
        endText: String(action.candidate.toPage),
        confirmed: false,
        confirmedSummary: null,
      };
    case 'set-range':
      return { ...state, startText: action.start, endText: action.end, confirmed: false, confirmedSummary: null };
    case 'adopt':
      return {
        ...state,
        adopted: action.source,
        editing: false,
        editedEntries: action.entries.map((entry) => ({ ...entry })),
        confirmed: false,
        confirmedSummary: null,
      };
    case 'start-manual':
      // P3.1B thin/empty 手动建草稿：从空白行开始手填，不复制任何垃圾基线。
      return {
        ...state,
        adopted: 'manual',
        editing: true,
        editedEntries: [blankEditableEntry(nextManualKey(state.editedEntries))],
        confirmed: false,
        confirmedSummary: null,
      };
    case 'add-entry':
      if (!state.adopted || !state.editing) return state;
      return {
        ...state,
        editedEntries: [...state.editedEntries, blankEditableEntry(nextManualKey(state.editedEntries))],
        confirmed: false,
        confirmedSummary: null,
      };
    case 'remove-entry':
      if (!state.adopted || !state.editing) return state;
      return {
        ...state,
        editedEntries: state.editedEntries.filter((entry) => entry.key !== action.key),
        confirmed: false,
        confirmedSummary: null,
      };
    case 'start-edit':
      if (!state.adopted || state.editedEntries.length === 0) return state;
      return { ...state, editing: true, confirmed: false, confirmedSummary: null };
    case 'update-entry':
      return {
        ...state,
        editedEntries: state.editedEntries.map((entry) =>
          entry.key === action.key ? { ...entry, ...action.patch, key: entry.key } : entry
        ),
        confirmed: false,
        confirmedSummary: null,
      };
    case 'confirm': {
      if (!state.adopted || state.editedEntries.length === 0) return state;
      return {
        ...state,
        editing: false,
        confirmed: true,
        confirmedSummary: summarizeConfirmedEntries(state.adopted, action.range, state.editedEntries),
      };
    }
    case 'reset-flow':
      return { ...initialTocConfirmState };
    case 'clear-results':
      return {
        ...state,
        adopted: null,
        editing: false,
        editedEntries: [],
        confirmed: false,
        confirmedSummary: null,
      };
    default:
      return state;
  }
}

