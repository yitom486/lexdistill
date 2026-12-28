import { useState } from 'react';
import { PdfExamImport } from './PdfExamImport.js';
import { FileCheck2, Import } from 'lucide-react';
import type { AssessmentScope } from '../../queries/assessment.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { Textarea } from '../ui/textarea.js';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group.js';
import { MaterialLibrary, SaveMaterial } from './MaterialArchive.js';
import { ExcerptPicker } from './ExcerptPicker.js';
import { MaterialAnalysis } from './MaterialAnalysis.js';
import { useImportForm } from './useImportForm.js';

export function ImportQuestions({ scope, offline = false }: { scope: AssessmentScope; offline?: boolean }) {
  const source = useImportForm(scope, offline);
  const { form, edit, read, fileRef, selectFile, loadExample, busy, preview, commit, valid, validate, confirm,
    fetchSource, canFetch, cancelRead, clear, analysis } = source;
  const [pdf, setPdf] = useState(false);
  if (pdf) return <PdfExamImport scope={scope} back={() => setPdf(false)} />;
  const reading = form.format === 'text';
  const result = preview.data;
  return <section className="surface-card space-y-5 rounded-2xl p-5 sm:p-6" aria-label="导入学习材料">
    <header className="space-y-2">
      <h3 className="text-lg font-semibold text-ink">添加学习材料</h3>
      <ToggleGroup className="flex-wrap" aria-label="文件格式" disabled={busy} value={[form.format]} onValueChange={([format]) => {
        if (format === 'pdf') setPdf(true);
        if (format === 'csv' || format === 'json' || format === 'text') edit({ format });
      }}>
        <ToggleGroupItem value="csv">CSV</ToggleGroupItem>
        <ToggleGroupItem value="json">JSON</ToggleGroupItem>
        <ToggleGroupItem value="text">阅读原文</ToggleGroupItem>
        {!offline && <ToggleGroupItem value="pdf">PDF 试卷</ToggleGroupItem>}
      </ToggleGroup>
      <p className="text-sm leading-6 text-ink-muted">{offline
        ? reading ? '粘贴原文或选择 TXT、Markdown 文件，保存到本机原文库。' : '预览后确认导入，题目保存在本机。每批最多 500 题。'
        : reading
        ? '粘贴原文、选择 TXT 或 Markdown 文件，也可以读取网页。可逐段选中并加入选段，预览后再决定是否交给 AI 分析。'
        : '导入已有的单选题或填空题。每批最多 500 题，预览和判分在本机完成。'} 仅支持 UTF-8，上限 1 MiB。</p>
    </header>
    {reading && <MaterialLibrary source={source} />}
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Input label="出处网址（选填）" aria-label="出处网址" type="url" value={form.url ?? ''} disabled={busy}
          className="min-w-0 flex-auto" placeholder="https://…" onChange={url => edit({ url: url.trim() || null })} />
        {!offline && (read.isPending && read.variables && 'format' in read.variables
          ? <Button variant="outline" onClick={cancelRead}>取消读取</Button>
          : <Button variant="outline" disabled={busy || !canFetch} onClick={fetchSource}>读取网址</Button>)}
      </div>
      <p className="text-xs leading-5 text-ink-muted">{offline
        ? '网址仅用于匹配来源，不会联网读取。'
        : '仅点击读取时访问外站。使用公开 HTTPS 链接，不含账号、参数或片段。已有内容时网址只作记录，清空后可重新读取。'}</p>
    </div>
    <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Input className="hidden" label="题库文件" type="file" accept=".csv,.json,.txt,.md" value="" ref={fileRef}
            onChange={selectFile} disabled={busy} />
          <Button variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
            {read.isPending ? '正在读取…' : '选择本机文件'}
          </Button>
          {read.isSuccess && <span role="status" className="min-w-0 flex-1 basis-36 break-all text-sm text-ink-soft">
            已载入 {read.data.filename}{read.data.text !== form.text && ' · 内容已编辑'}
          </span>}
        </div>
      {!reading && <Button variant="ghost" disabled={busy || !!form.text.trim()} onClick={loadExample}>载入示例</Button>}
      {form.text && <Button variant="ghost" disabled={busy} onClick={clear}>清空本次输入</Button>}
    </div>
    {read.isError && <p role="alert" className="text-sm text-destructive">读取失败。{read.error.message}
      {form.text && <Button variant="ghost" size="sm" onClick={() => read.reset()}>继续使用上次的内容</Button>}</p>}
    <label className="block text-xs font-medium text-ink-muted">{reading ? offline ? '阅读原文' : '阅读原文，可选中一段单独预览或加入选段' : '文件内容，也可直接粘贴'}
      <Textarea aria-label={reading ? '阅读原文' : '文件内容'} spellCheck={false} rows={5} value={form.text} disabled={busy}
        onSelect={event => {
          const field = event.currentTarget;
          if (reading && !offline) source.excerpts.select(field);
        }}
        className="mt-2 font-mono text-xs leading-5 text-ink" onChange={e => edit({ text: e.target.value })} />
    </label>
    {reading && !offline && <div className="flex flex-wrap items-center justify-between gap-2">
      <ToggleGroup aria-label="出题类型" disabled={busy} value={[form.type]} onValueChange={([type]) => {
        if (type === 'choice' || type === 'fill') edit({ type });
      }}>
        <ToggleGroupItem value="choice">单选</ToggleGroupItem>
        <ToggleGroupItem value="fill">填空</ToggleGroupItem>
      </ToggleGroup>
      <span className="text-xs text-ink-muted">{form.text.trim().length} 字符 · 每段至少 10 字符</span>
    </div>}
    {reading && !offline && <ExcerptPicker source={source} />}
    <Input label="来源名称" aria-label="来源名称" value={form.label} disabled={busy} maxLength={180} onChange={label => edit({ label })} />
    <div className="space-y-2">
      <p className="text-xs text-ink-muted">请确认使用权限。{!reading && '修订题目时请保留来源名称、网址和题目 ID。'}</p>
      <ToggleGroup className="flex-wrap" aria-label="使用权限" disabled={busy} value={form.rights ? [form.rights] : []}
        onValueChange={([rights]) => edit({ rights: rights === 'original' || rights === 'authorized' || rights === 'open' ? rights : null })}>
        <ToggleGroupItem value="original">本人原创</ToggleGroupItem>
        <ToggleGroupItem value="authorized">获授权</ToggleGroupItem>
        <ToggleGroupItem value="open">开放许可</ToggleGroupItem>
      </ToggleGroup>
    </div>
    {reading && <SaveMaterial source={source} />}
    {form.text && form.label && form.rights && !valid && !(reading && source.canSave) && <p className="text-sm text-destructive">请核对来源、网址格式和内容长度。</p>}
    {reading && !offline && <>
      <div className="flex flex-wrap gap-2">
      {source.canSelect && <Button variant="outline" disabled={busy || read.isError} onClick={source.previewSelection}>预览选中段落</Button>}
      {!analysis.preview.isSuccess && <Button disabled={busy || !valid || read.isError} onClick={validate}>
        {analysis.preview.isPending ? '检查中…' : source.excerpts.items.length ? '预览 ' + source.excerpts.items.length + ' 个选段' : '预览发送内容'}
      </Button>}
      </div>
      <MaterialAnalysis scope={scope} analysis={analysis} />
    </>}
    {!reading && <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" disabled={busy || !valid || read.isError} onClick={validate}>
        <FileCheck2 className="size-4" />{preview.isPending ? '检查中…' : '预览文件'}
      </Button>
      {result && !commit.isSuccess && <>
        <p className="text-sm text-ink-muted">共 {result.lines.length} 题 · 可写入 {result.changes} · 待修正 {result.invalid}</p>
        <Button disabled={busy || result.invalid > 0 || !result.changes} onClick={confirm}><Import className="size-4" />
          {commit.isPending ? '导入中…' : '确认导入'}</Button>
      </>}
      {commit.isSuccess && <p role="status" className="text-sm font-medium text-accent-ink">已写入 {commit.data.created} 题，跳过 {commit.data.skipped} 题。{offline ? '可在题库目录查看。' : '可前往题库练习。'}</p>}
    </div>}
    {(preview.error || commit.error) && <p role="alert" className="text-sm text-destructive">
      {preview.error?.message ?? commit.error?.message} 请重新预览后核对。</p>}
    {result && <ol aria-label="导入预览" className="max-h-60 space-y-2 overflow-y-auto text-sm">
      {result.lines.map(line => <li key={line.row} className={line.status === 'invalid' ? 'break-all text-destructive' : 'break-all text-ink-soft'}>
        {line.row} · {line.externalId} {line.skillId} · {line.message}
      </li>)}
    </ol>}
  </section>;
}
