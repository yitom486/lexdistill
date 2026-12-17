import type { AssessmentScope } from '../../queries/assessment.js';
import { ModelPicker, useTaskModel } from '../TaskModelPicker.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group.js';
import { ModelTaskStatus } from './ModelTaskStatus.js';
import { PendingReview, useReviewQueue } from './PendingReview.js';
import { usePdfExam } from './usePdfExam.js';

export function PdfExamImport({ scope, back }: { scope: AssessmentScope; back: () => void }) {
  const { busy, form, edit, select, fileRef, preview, progress, previewNext, canSend, confirm, task, status, check } = usePdfExam(scope);
  const model = useTaskModel();
  const retry = progress?.blocked === 'unconfirmed';
  const sendLabel = retry ? '已核对上次请求，确认重新发送' : '确认发送并识别';
  const queue = useReviewQueue(scope);
  return <section className="surface-card space-y-5 rounded-2xl p-5" aria-label="导入 PDF 试卷">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-lg font-semibold">从 PDF 识别试题</h3>
      <Button variant="ghost" disabled={busy} onClick={back}>返回其他格式</Button>
    </header>
    <p className="text-sm text-ink-muted">试卷上限 16 MiB。每次选 1 至 3 个连续物理页，包含完整的单选或填空题，最多 5 题。请核对跨页题和答案所在页。</p>
    <Input ref={fileRef} type="file" className="hidden" accept=".pdf" label="试卷文件" value="" onChange={select} disabled={busy} />
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={busy}>选择 PDF 文件</Button>
      <span className="min-w-0 break-all text-sm">{form.file?.name}</span>
    </div>
    <Input label="试卷来源" aria-label="试卷来源" value={form.label} onChange={label => edit({label})} maxLength={110} disabled={busy} />
    <div className="grid grid-cols-2 gap-3">
      <Input type="number" min={1} label="起始页" value={form.start} onChange={start => edit({start})} disabled={busy} />
      <Input type="number" min={1} label="结束页" value={form.end} onChange={end => edit({end})} disabled={busy} />
    </div>
    <ToggleGroup className="flex-wrap" aria-label="试卷使用权限" disabled={busy} value={form.rights ? [form.rights] : []}
      onValueChange={([rights]) => edit({rights: rights === 'original' || rights === 'authorized' || rights === 'open' ? rights : null})}>
      <ToggleGroupItem value="original">本人原创</ToggleGroupItem>
      <ToggleGroupItem value="authorized">获授权</ToggleGroupItem>
      <ToggleGroupItem value="open">开放许可</ToggleGroupItem>
    </ToggleGroup>
    <Button variant="outline" disabled={busy || !form.file || !form.label.trim() || !form.rights}
      onClick={() => { task.reset(); status.reset(); preview.mutate(form); }}>{preview.isPending ? '正在本机预览…' : '预览试卷页'}</Button>
    {preview.isError && <p role="alert" className="text-destructive">{preview.error.message}</p>}
    {preview.isSuccess && <section className="space-y-4" aria-label="确认试卷内容">
      <div className="max-h-96 space-y-4 overflow-y-auto rounded-xl bg-surface-dim p-3">
        {preview.data.packet.pages.map(({page,png}) => <figure key={page}>
          <figcaption className="mb-2 text-sm">第 {page} 页</figcaption>
          <img className="mx-auto h-auto max-w-full" alt={'试卷第 ' + page + ' 页'} src={'data:image/png;base64,' + png} />
        </figure>)}
      </div>
      {progress && <div className="space-y-2 text-sm">
        <p>全卷共 {progress.totalPages} 页，已识别 {progress.completed.length + (task.isSuccess ? preview.data.packet.pages.length : 0)} 页。</p>
        {progress.blocked === 'completed' && <p role="status">所选范围含已识别的页面，请核对待审区或题库。可调整页码继续。</p>}
        {progress.blocked === 'running' && <p role="status">所选页面仍在识别，请稍后重新预览。</p>}
        {progress.nextPage && (progress.blocked === 'completed' || task.isSuccess) &&
          <Button variant="outline" disabled={busy} onClick={previewNext}>预览下一页（第 {progress.nextPage} 页）</Button>}
      </div>}
      {canSend && !task.isSuccess && <>
        {retry && <p role="alert" className="text-destructive">上次识别尚未确认停止。请先核对运行状态和待审区，重新发送可能重复消耗额度。</p>}
        <p className="text-sm text-ink-muted">确认后仅发送以上页面图、页码、语种和识别要求。请核对有权发送且不含隐私，可能消耗额度。未发现卷面答案时由 AI 推断。预览 5 分钟内有效。</p>
        <ModelPicker value={model} disabled={busy} />
        <ModelTaskStatus task={task} status={status} check={check} stopLabel="停止识别" />
        {task.isIdle && <Button aria-label={sendLabel} disabled={busy || !model.selection} onClick={() => confirm(model.selection)}>{sendLabel}</Button>}
      </>}
    </section>}
    {task.isSuccess && <p role="status">已识别 {task.data.versionIds.length} 题。请与原卷逐题核对题量、出处和答案。</p>}
    <PendingReview scope={scope} form={{...queue, busy:busy || queue.review.isPending}} />
  </section>;
}
