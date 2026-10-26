import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select.js';
import type { EditableTocEntry } from '../../lib/toc-confirm-state.js';
import type { TocDraftConfidence, TocReviewDiffRow } from '../../lib/toc-confirm-types.js';
import { changeLabel } from '../../lib/toc-result-view.js';

function kindLabel(kind: string): string {
  return kind === 'lesson' ? '课' : '节';
}

function confidenceLabel(confidence: TocDraftConfidence | null): string {
  return confidence ?? '—';
}

function rowTone(change: TocReviewDiffRow['change']): string {
  if (change === 'add') return 'bg-toc-add-bg border-toc-add-border';
  if (change === 'update') return 'bg-toc-update-bg border-toc-update-border';
  if (change === 'remove') return 'bg-toc-remove-bg border-toc-remove-border';
  return 'bg-toc-surface border-toc-border';
}

function statusTone(change: TocReviewDiffRow['change']): string {
  if (change === 'add') return 'bg-toc-add-bg text-toc-add-fg border-toc-add-border';
  if (change === 'update') return 'bg-toc-update-bg text-toc-update-fg border-toc-update-border';
  if (change === 'remove') return 'bg-toc-remove-bg text-toc-remove-fg border-toc-remove-border';
  return 'bg-toc-surface text-toc-muted border-toc-border';
}

interface TocResultTableProps {
  visibleRows: Array<{ diff: TocReviewDiffRow; edited: EditableTocEntry }>;
  adopted: ReadonlySet<string>;
  isDirty: (key: string) => boolean;
  updateRow: (key: string, patch: Partial<EditableTocEntry>) => void;
  adoptRows: (ids: string[]) => void;
  unmarkRow: (id: string) => void;
}

export function TocResultTable({
  visibleRows,
  adopted,
  isDirty,
  updateRow,
  adoptRows,
  unmarkRow,
}: TocResultTableProps) {
  return (
        <table className="w-full border-collapse text-[14px]">
          <thead className="sticky top-0 bg-toc-surface">
            <tr className="text-left text-[12px] text-toc-muted">
              <th className="w-24 px-2 py-2 font-bold">状态</th>
              <th className="px-2 py-2 font-bold">标题</th>
              <th className="w-28 px-2 py-2 font-bold">印刷页</th>
              <th className="w-20 px-2 py-2 font-bold">层级</th>
              <th className="w-20 px-2 py-2 font-bold">置信度</th>
              <th className="w-64 px-2 py-2 font-bold">变更依据</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map(({ diff, edited }) => {
              const isAdopted = adopted.has(diff.entryId);
              const struck = diff.change === 'remove' ? 'line-through' : '';
              // remove 行展示的是删除快照（entries 已无此条），输入框只读，确认=确认删除。
              const readOnly = diff.change === 'remove';
              // P3.5-FIX2：keep 脏行显式转为人工 update（徽标/底色同步翻转，不静默）。
              const dirtyKeep = diff.change === 'keep' && isDirty(diff.entryId);
              const effectiveChange = dirtyKeep ? 'update' : diff.change;
              return (
                <tr key={diff.entryId} className={`border-t border-toc-border ${rowTone(effectiveChange)}`}>
                  <td className="px-2 py-1 align-top">
                    <span className="flex flex-col items-start gap-1">
                      <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[12px] font-bold ${statusTone(effectiveChange)}`}>
                        {dirtyKeep ? '修改（人工）' : changeLabel(diff.change, diff.needsReview)}
                      </span>
                      {isAdopted && (
                        <Badge variant="outline" className="text-[10px]">
                          已采用
                        </Badge>
                      )}
                    </span>
                  </td>
                  <td className="px-2 py-1 align-top">
                    <input
                      type="text"
                      aria-label={`条目标题 ${diff.entryId}`}
                      value={edited.title}
                      disabled={readOnly}
                      onChange={(e) => updateRow(edited.key, { title: e.target.value })}
                      className={`h-9 min-h-[36px] w-full rounded-lg border border-toc-border bg-toc-surface px-2 text-toc-strong outline-none ${struck}`}
                    />
                    {((diff.change === 'update' && diff.before && diff.before.title !== edited.title) ||
                      (dirtyKeep && diff.before && diff.before.title !== edited.title)) && (
                      <p className="mt-0.5 truncate text-[12px] text-toc-muted">原：{diff.before.title}</p>
                    )}
                    {diff.change === 'remove' && diff.before && (
                      <p className="mt-0.5 truncate text-[12px] text-toc-muted">删前：{diff.before.title}</p>
                    )}
                  </td>
                  <td className="px-2 py-1 align-top">
                    <input
                      type="number"
                      min={1}
                      aria-label={`印刷页码 ${diff.entryId}`}
                      title="教材印刷页（书内页码），不是 PDF 物理页"
                      value={edited.printedPage}
                      disabled={readOnly}
                      onChange={(e) => updateRow(edited.key, { printedPage: e.target.value })}
                      className="h-9 min-h-[36px] w-full rounded-lg border border-toc-border bg-toc-surface px-2 font-mono text-toc-strong outline-none"
                    />
                  </td>
                  <td className="px-2 py-1 align-top">
                    <Select
                      value={edited.level === 1 ? '1' : '2'}
                      disabled={readOnly}
                      onValueChange={(v) => {
                        if (v === '1' || v === '2') updateRow(edited.key, { level: v === '1' ? 1 : 2 });
                      }}
                    >
                      <SelectTrigger className="h-9 min-h-[36px] w-full text-[14px]" aria-label={`层级 ${diff.entryId}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1" className="text-[14px]">
                          1·课
                        </SelectItem>
                        <SelectItem value="2" className="text-[14px]">
                          2·节
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="mt-0.5 text-[10px] text-toc-muted">{kindLabel(edited.kind)}</p>
                  </td>
                  <td className="px-2 py-1 align-top">
                    <span className="font-mono text-[14px] text-toc-muted" title={edited.confidence === null ? 'OCR 原文保留，未经 AI 判定' : undefined}>
                      {confidenceLabel(edited.confidence)}
                    </span>
                    {diff.needsReview && (
                      <p className="mt-0.5 text-[12px] font-bold text-toc-review-fg">待确认</p>
                    )}
                  </td>
                  <td className="px-2 py-1 align-top">
                    <p className="text-[14px] text-toc-strong">{diff.reason ?? '—'}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-1 h-6 text-[10px]"
                      aria-pressed={isAdopted}
                      aria-label={isAdopted ? `撤销确认 ${diff.entryId}` : `确认本条 ${diff.entryId}`}
                      onClick={() => {
                        if (isAdopted) unmarkRow(diff.entryId);
                        else adoptRows([diff.entryId]);
                      }}
                    >
                      {isAdopted ? '撤销确认' : '确认本条'}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
  );
}
