import * as React from 'react';
import { Button } from '../ui/button.js';
import { Dialog, DialogContent } from '../ui/dialog.js';
import type { TocChangeFilter } from '../../lib/toc-result-view.js';
import { adoptedSummaryText, type TocAdoptReport } from '../../lib/toc-result-view.js';
import type { TocReviewDraft } from '../../lib/toc-confirm-types.js';
import { useTocResultDialogState, type TocInitialAdoption } from './useTocResultDialogState.js';
import { TocResultTable } from './TocResultTable.js';

/**
 * CMD-LINGUA-P3.5 AI 目录结果大 Dialog（只读网关数据 + 页面临时状态，零写）。
 *
 * 布局铁律（任务验收项）：
 * - 结果 Dialog ≥ 90vw / 90vh；header / footer 固定；目录表是唯一的滚动区；
 * - 默认展示完整合并后目录；“仅看变更”筛选去掉 keep 行；
 * - 表格列严格对齐：状态、标题、印刷页、层级、置信度、变更依据；
 * - 不允许多个并排独立滚动区（warnings 与表格同处一个滚动容器）。
 * 颜色铁律：只用 toc 语义工具类（bg-toc、text-toc、border-toc 前缀，index.css 双模式定义），
 * 禁止色值字面量、hex、arbitrary color（静态门禁锁定）。
 * 采用铁律（P3.5-FIX）：勾选只活本组件 useState；点“采用 N 项变更”回传
 * {selectedIds, edited} 给父级，最终 entries 由父级以 baseline + 回执构造；
 * 不调任何 mutation/fetch；关闭即失（父级已存回执， reopen 回显）。
 * 组件内禁止 import 任何 queries/mutation。
 */

export interface TocResultDialogContentProps {
  rangeText: string;
  baselineCount: number;
  draft: TocReviewDraft;
  initialFilter?: TocChangeFilter;
  /** 关闭再打开回显（父级状态为准；缺席=全新）。 */
  initialAdoption?: TocInitialAdoption;
  /** 关闭（稍后处理按钮用）。 */
  onClose(): void;
  /**
   * 采用回执：用户点“采用 N 项变更”时回传选中 id + 当前全部编辑行。
   * 最终 entries 由父级以 baseline + 本回执构造；Dialog 自身只做展示与勾选。
   */
  onAdopt?(report: TocAdoptReport): void;
}

export function TocResultDialogContent(props: TocResultDialogContentProps): React.ReactElement {
  const { rangeText, baselineCount, draft, initialFilter, initialAdoption, onClose, onAdopt } = props;
  const {
    filter,
    setFilter,
    adopted,
    visibleRows,
    adoptableCount,
    isDirty,
    updateRow,
    adoptRows,
    unmarkRow,
    handleAdoptMarked,
    handleAdoptAll,
  } = useTocResultDialogState({
    draft,
    ...(initialFilter ? { initialFilter } : {}),
    ...(initialAdoption ? { initialAdoption } : {}),
    ...(onAdopt ? { onAdopt } : {}),
  });

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="shrink-0 space-y-1.5">
        <p className="text-[14px] font-bold text-toc-strong">AI 目录草稿（待人工确认，未入库）</p>
        <p className="text-[11px] text-toc-muted">
          AI 重建目录（保留正确项并标记变更）：{rangeText} · 基线 {baselineCount} 条 → 合并 {draft.entries.length} 条
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex shrink-0 items-center gap-1" role="group" aria-label="目录显示范围">
            <Button
              type="button"
              variant={filter === 'all' ? 'default' : 'outline'}
              size="sm"
              className="h-7 text-[11px]"
              aria-pressed={filter === 'all'}
              onClick={() => setFilter('all')}
            >
              完整目录
            </Button>
            <Button
              type="button"
              variant={filter === 'changed' ? 'default' : 'outline'}
              size="sm"
              className="h-7 text-[11px]"
              aria-pressed={filter === 'changed'}
              onClick={() => setFilter('changed')}
            >
              仅看变更（{adoptableCount}）
            </Button>
          </span>
        </div>
        <p className="text-[11px] text-toc-muted">印刷页为书内页码，非 PDF 物理页，请勿直接当页码跳转。</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {draft.warnings.length > 0 && (
          <div className="mb-2 space-y-0.5 rounded-xl border border-toc-border bg-toc-surface p-2 text-[11px] text-toc-strong">
            <p className="font-bold">AI 存疑提醒：</p>
            {draft.warnings.map((warning, index) => (
              <p key={`warn-${index}`}>· {warning}</p>
            ))}
          </div>
        )}
        {visibleRows.length === 0 && (
          <p className="p-2 text-[11px] text-toc-muted">筛选条件下无条目。</p>
        )}
        <TocResultTable
          visibleRows={visibleRows}
          adopted={adopted}
          isDirty={isDirty}
          updateRow={updateRow}
          adoptRows={adoptRows}
          unmarkRow={unmarkRow}
        />
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-toc-border pt-2">
        <p className="text-[11px] text-toc-muted">{adoptedSummaryText(adopted.size, adoptableCount)}</p>
        <span className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" className="h-7 text-[11px]" onClick={onClose}>
            稍后处理
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-[11px]"
            disabled={adopted.size === 0}
            onClick={handleAdoptMarked}
          >
            采用已确认 {adopted.size} 项
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-7 text-[11px]"
            disabled={adoptableCount === 0}
            onClick={handleAdoptAll}
          >
            确认全部并采用
          </Button>
        </span>
      </div>
    </div>
  );
}

export interface TocResultDialogProps extends Omit<TocResultDialogContentProps, 'onClose'> {
  open: boolean;
  onOpenChange(open: boolean): void;
}

export function TocResultDialog(props: TocResultDialogProps): React.ReactElement {
  const { open, onOpenChange, ...contentProps } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[90vh] w-[90vw] max-w-none flex-col" showCloseButton aria-label="AI 目录草稿结果">
        <TocResultDialogContent {...contentProps} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
