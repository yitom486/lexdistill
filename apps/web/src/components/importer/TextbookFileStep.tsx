import { ArrowRight, BookOpen, FolderOpen } from 'lucide-react';
import { Button } from '../ui/button.js';
import { PasteTextbook } from './PasteTextbook.js';
import { ImportOptions } from './ImportOptions.js';
import { TextbookImportInspection } from './TextbookImportInspection.js';
import type { TextbookPipelineImporterTabProps } from './TextbookPipelineImporterTab.js';
import type { useTextbookImportFlow } from './useTextbookImportFlow.js';

export function TextbookFileStep({ flow, source, onClear }: {
  flow: ReturnType<typeof useTextbookImportFlow>; source: TextbookPipelineImporterTabProps; onClear: () => void;
}) {
  const { userId, localFiles } = flow;
  const documentSource = Boolean(source.docPath.trim() || source.docUrl.trim());
  const selectedName = flow.filename || source.docPath.split(/[/\\]/).pop() || source.docUrl;
  const busy = flow.startMutation.isPending || flow.smart.pending;
  const pdfPathField = <label className="block space-y-2">本地 PDF 路径
          <input aria-label="本地 PDF 路径" value={source.pdfPath} onChange={event => { source.setPdfPath(event.target.value); source.setPdfFile(null); source.setDocPath(''); }} placeholder="粘贴 PDF 文件路径" className="w-full rounded-lg border border-line bg-surface p-2 text-ink" />
        </label>;
  const newPdf = !documentSource && flow.path && !flow.targetDocument && !flow.entries &&
    flow.inspection.data?.status === 'not_imported' && !flow.inspection.isError;
  return <div className="space-y-4 text-sm text-ink">
    <section className={selectedName
      ? 'flex flex-wrap items-center gap-4 rounded-2xl border border-line-soft bg-paper-soft p-4'
      : 'flex flex-col items-center gap-4 rounded-2xl border border-line-soft bg-paper-soft px-6 py-8 text-center'}>
      <BookOpen className="h-8 w-8 shrink-0 text-accent-ink" />
      <div className="min-w-0 max-w-full flex-1">
        <h3 className="break-words font-serif text-xl font-semibold">{selectedName || '选择一本教材'}</h3>
        {newPdf ? <p className="mt-1 text-xs text-ink-muted">{flow.inspection.data?.summary}</p>
          : !selectedName && <p className="mt-2 text-sm text-ink-muted">{localFiles ? '此处选择 PDF，文本和电子书请用下方的本机导入。' : '支持 PDF、EPUB 和 MOBI。'}</p>}
      </div>
      {newPdf && <Button variant="ghost" size="sm" disabled={busy || flow.inspection.isFetching} onClick={() => void flow.recheck()}>重新检测</Button>}
      <Button variant={selectedName ? 'outline' : 'default'} disabled={busy} onClick={flow.browse}>
        <FolderOpen className="h-4 w-4" />{selectedName ? '更换教材文件' : '浏览本地文件'}
      </Button>
    </section>
    {source.pdfFileError && <p role="alert" className="text-ink-rose-700-rose-400">{source.pdfFileError}</p>}
    {source.docNote && <p className="text-xs text-ink-muted">{source.docNote}</p>}
    {!newPdf && (flow.filename || flow.activeJob) && <TextbookImportInspection result={flow.inspection.data} document={flow.displayDocument}
      pending={flow.inspection.isFetching} error={flow.inspection.error} onRecheck={() => { void flow.recheck(); }}
      onContinue={() => flow.setStep(2)} onUse={source.onSelectBook} />}
    {newPdf && (
      <section aria-label="智能导入说明" className="space-y-2 rounded-xl border border-line-soft bg-paper-soft p-4">
        <p className="font-semibold">智能导入 · {({ ja: '日语', en: '英语', ko: '韩语' })[flow.pipelineLanguage]}</p>
        <p className="text-xs leading-5 text-ink-muted">AI 会读取目录，核对通过后自动逐章提取正文，可能消耗模型额度。无法核对时会停在目录草稿，等你确认。</p>
        <p className="text-xs text-ink-muted">目录 · {flow.smart.model || '默认模型'}　正文 · {flow.pipelineModel || '默认模型'}</p>
        <p className="text-xs text-ink-muted">{flow.validConfig ? '如需调整语言、页码或模型，请选专业导入。' : '提取参数超出范围，请在专业导入中调整。'}</p>
        {flow.smart.pending && <p role="status">正在识别目录并核对各章首页…</p>}
        {flow.startMutation.isPending && <p role="status">正在启动正文提取…</p>}
      </section>
    )}
    <div className="flex flex-wrap justify-between gap-3">
      <Button variant="ghost" size="sm" disabled={!selectedName || flow.documentMutation.isPending || flow.startMutation.isPending || flow.smart.pending} onClick={onClear}>清除选择</Button>
      {documentSource ? <Button disabled={flow.documentMutation.isPending} onClick={flow.importDocument}>
        {flow.documentMutation.isPending ? '正在导入…' : '导入文档'}<ArrowRight className="h-4 w-4" />
      </Button> : flow.smart.pending ? <Button variant="outline" onClick={flow.smart.cancel}>停止识别</Button> : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!flow.filename || flow.inspection.isFetching || flow.inspection.isError || flow.startMutation.isPending}
            onClick={() => flow.setStep(2)}>{flow.targetDocument ? '查看已保存目录' : '专业导入'}<ArrowRight className="h-4 w-4" /></Button>
          {newPdf &&
            <Button disabled={!flow.smart.enabled} onClick={flow.smart.start}>智能导入<ArrowRight className="h-4 w-4" /></Button>}
        </div>
      )}
    </div>
    <fieldset className="min-w-0" disabled={busy}>
      {localFiles ? <PasteTextbook key={userId} userId={userId}>{pdfPathField}</PasteTextbook> :
        <ImportOptions title="使用文件路径或网址" summary="已有文件路径，或需要导入网页文档" defaultOpen={Boolean(source.docPath || source.docUrl)}>
          {pdfPathField}
          <input aria-label="电子书路径" value={source.docPath} onChange={event => { source.setDocPath(event.target.value); source.setDocUrl(''); }} placeholder="本地 EPUB / MOBI 路径" className="w-full rounded-lg border border-line bg-surface p-2 text-ink" />
          <input aria-label="网页文档网址" value={source.docUrl} onChange={event => { source.setDocUrl(event.target.value); source.setDocPath(''); }} placeholder="网页文档网址" className="w-full rounded-lg border border-line bg-surface p-2 text-ink" />
        </ImportOptions>}
    </fieldset>
  </div>;
}
