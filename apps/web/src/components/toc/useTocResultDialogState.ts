import * as React from 'react';
import type { EditableTocEntry } from '../../lib/toc-confirm-state.js';
import { diffSideToEditable } from '../../lib/toc-confirm-state.js';
import type { TocReviewDraft } from '../../lib/toc-confirm-types.js';
import {
  buildAdoptReport,
  countAdoptable,
  filterDiffRows,
  type TocAdoptReport,
  type TocChangeFilter,
} from '../../lib/toc-result-view.js';

export interface TocInitialAdoption {
  /** 父级已存的选中 id（关闭再打开回显用）。 */
  ids: string[];
  /** 父级已存的编辑（entryId → 行；打开时覆盖草稿值）。 */
  editedById: Record<string, EditableTocEntry>;
}

interface UseTocResultDialogStateOptions {
  draft: TocReviewDraft;
  initialFilter?: TocChangeFilter;
  initialAdoption?: TocInitialAdoption;
  onAdopt?(report: TocAdoptReport): void;
}

function toRowState(entry: TocReviewDraft['entries'][number]): EditableTocEntry {
  return {
    key: entry.entryId,
    title: entry.title,
    printedPage: String(entry.printedPage),
    level: entry.level,
    kind: entry.kind,
    confidence: entry.confidence,
  };
}

export function useTocResultDialogState({
  draft,
  initialFilter,
  initialAdoption,
  onAdopt,
}: UseTocResultDialogStateOptions) {
  const [filter, setFilter] = React.useState<TocChangeFilter>(initialFilter ?? 'all');
  const [rows, setRows] = React.useState<EditableTocEntry[]>(() => {
    const entryIds = new Set(draft.entries.map((entry) => entry.entryId));
    const stored = initialAdoption?.editedById ?? {};
    const applyStored = (row: EditableTocEntry): EditableTocEntry => {
      const saved = stored[row.key];
      return saved ? { ...saved, key: row.key } : row;
    };
    const base = draft.entries.map((entry) => applyStored(toRowState(entry)));
    for (const diff of draft.diff) {
      if (entryIds.has(diff.entryId)) continue;
      const side = diff.before ?? diff.after;
      if (side) base.push(applyStored(diffSideToEditable(diff.entryId, side)));
    }
    return base;
  });
  const [adopted, setAdopted] = React.useState<ReadonlySet<string>>(
    () => new Set(initialAdoption?.ids ?? [])
  );
  // P3.5-FIX2：初始行快照（脏检查用；编辑即自动标记，绝不静默丢编辑）。
  // 首挂载一次性快照；新批次靠父级 key 重挂，旧快照随组件销毁。
  const initialRowsRef = React.useRef<Map<string, EditableTocEntry> | null>(null);
  if (initialRowsRef.current === null) {
    initialRowsRef.current = new Map(rows.map((row) => [row.key, { ...row }]));
  }
  const isDirty = (key: string): boolean => {
    const initial = initialRowsRef.current?.get(key);
    const current = rows.find((row) => row.key === key);
    if (!initial || !current) return false;
    return (
      current.title !== initial.title ||
      current.printedPage !== initial.printedPage ||
      current.level !== initial.level ||
      current.kind !== initial.kind
    );
  };

  const visibleDiff = filterDiffRows(draft.diff, filter);
  const visibleRows = React.useMemo(() => {
    const byId = new Map(rows.map((row) => [row.key, row]));
    return visibleDiff
      .map((row) => ({ diff: row, edited: byId.get(row.entryId) ?? null }))
      .filter((item): item is { diff: (typeof visibleDiff)[number]; edited: EditableTocEntry } => item.edited !== null);
  }, [visibleDiff, rows]);
  const adoptableCount = countAdoptable(draft.diff);

  const updateRow = (key: string, patch: Partial<EditableTocEntry>): void => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    // P3.5-FIX2：任何编辑自动标记为已确认（keep 脏行转为人工 update，不静默丢失）。
    setAdopted((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  const adoptRows = (ids: string[]): void => {
    setAdopted((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  };

  const unmarkRow = (id: string): void => {
    setAdopted((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const changedIds = visibleRows.filter((item) => item.diff.change !== 'keep').map((item) => item.diff.entryId);

  /**
   * P3.5-FIX2 真实部分采用：
   * - 确认本条只标记（adoptRows）；
   * - 采用已确认只提交已标记项；
   * - 确认全部并采用才全选变更。
   */
  const handleAdoptMarked = (): void => {
    const report = buildAdoptReport(rows, adopted);
    if (onAdopt) onAdopt(report);
  };

  const handleAdoptAll = (): void => {
    const all = new Set([...adopted, ...changedIds]);
    setAdopted(all);
    if (onAdopt) onAdopt(buildAdoptReport(rows, all));
  };

  return {
    filter,
    setFilter,
    rows,
    adopted,
    visibleRows,
    adoptableCount,
    isDirty,
    updateRow,
    adoptRows,
    unmarkRow,
    handleAdoptMarked,
    handleAdoptAll,
  };
}
