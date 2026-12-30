import { type ReactNode, useState } from 'react';
import { useImportDocumentMutation } from '../../queries/textbook-library.js';
import { usesLocalReview } from '../../platform/local-review.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { Textarea } from '../ui/textarea.js';
import { ImportOptions } from './ImportOptions.js';

const languages = { ja: '日语', en: '英语', ko: '韩语' };

const files = [
  ['text', '文本文件', 'UTF-8 · TXT、MD、Markdown · 最大 5 MB'],
  ['epub', 'EPUB', '本机提取章节文字 · 未加密 EPUB · 最大 100 MB'],
  ['mobi', 'MOBI / AZW', '未加密、未压缩的旧版电子书 · 最大 100 MB'],
  ['pdftext', '文字 PDF', '每页一课，最多 64 页、32 MB。仅提取文字层，不含图片和扫描识别。'],
] as const;

export function PasteTextbook({ userId, children }: { userId: string; children?: ReactNode }) {
  const [source, setSource] = useState({ filePath: '', url: '' });
  const [filename, setFilename] = useState('');
  const [text, setText] = useState('');
  const save = useImportDocumentMutation(userId);
  if (!usesLocalReview(userId)) return null;
  const result = save.data;
  const picking = save.isPending && 'pickBookFile' in save.variables ? save.variables.pickBookFile : undefined;

  return <div className="space-y-3">
    {files.map(([kind, label, hint]) => <div key={kind} className="flex flex-wrap items-center gap-3">
      <Button variant="outline" disabled={save.isPending} onClick={() => save.mutate({ pickBookFile: kind })}>
        {picking === kind ? '正在选择或导入…' : `选择并导入${kind === 'text' || kind === 'pdftext' ? '' : ' '}${label}`}
      </Button>
      <span className="text-xs text-ink-muted">{hint}</span>
    </div>)}
    <ImportOptions title="粘贴课文" summary="本机导入纯文本或 Markdown，自动识别英、日、韩语">
      <Input label="教材名称（可选）" value={filename} maxLength={256} disabled={save.isPending}
        onChange={value => { save.reset(); setFilename(value); }} placeholder="未命名" />
      <label className="block space-y-2">
        <span>课文正文</span>
        <Textarea aria-label="课文正文" rows={7} value={text} disabled={save.isPending}
          onChange={event => { save.reset(); setText(event.target.value); }}
          placeholder={'# Lesson 1\nA: Good morning!'} />
      </label>
      <p className="text-xs text-ink-muted">可用「# 第1課」或「# Unit 1」分课。每次最多 64 课，每课最多 300 句。相同名称和正文只保存一次。</p>
      <Button disabled={save.isPending || !text.trim()} onClick={() => {
        save.mutate({ text, filename: filename.trim() || '未命名.txt' }, {
          onSuccess: () => { setText(''); setFilename(''); },
        });
      }}>{save.isPending && 'text' in save.variables ? '正在导入…' : '导入文本'}</Button>
    </ImportOptions>
    <ImportOptions title="使用文件路径或网址" summary="本机文件需确认路径，导入网页需要联网">
      {children}
      <Input label="电子书路径" aria-label="电子书路径" value={source.filePath} disabled={save.isPending}
        onChange={filePath => { save.reset(); setSource({ filePath, url: '' }); }}
        placeholder="TXT、Markdown、EPUB、MOBI、AZW 或文字 PDF 的绝对路径" />
      <Input label="网页文档网址" aria-label="网页文档网址" type="url" autoComplete="off"
        value={source.url} disabled={save.isPending} maxLength={8192} placeholder="https://…"
        onChange={url => { save.reset(); setSource({ filePath: '', url }); }} />
      <p className="text-xs text-ink-muted">仅限公开网页，最多读取 5 MB，保留约 2 万字以内的正文。</p>
      <Button disabled={save.isPending || !(source.filePath.trim() || source.url.trim())}
        onClick={() => save.mutate(source.filePath.trim()
          ? { filePath: source.filePath.trim() } : { url: source.url.trim() })}>
        {save.isPending && ('filePath' in save.variables || 'url' in save.variables) ? '正在导入…' : '导入文档'}
      </Button>
    </ImportOptions>
    {save.isError && <p role="alert" className="text-sm text-destructive">{save.error.message}</p>}
    {result?.language && <p role="status" className="text-sm">
      已导入《{result.title}》，共 {result.lessons} 课。请在{languages[result.language]}教材列表中查看。
    </p>}
  </div>;
}
