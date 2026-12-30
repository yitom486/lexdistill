import { useState } from 'react';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { useLocalScan, useScanEdits } from '../../queries/local-scan.js';
import { ImportOptions } from '../importer/ImportOptions.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { Textarea } from '../ui/textarea.js';

const messages = {
  picking: '请在系统窗口选择文件并确认发送范围。',
  rendering: '正在本机渲染所选页面…',
  running: 'Codex 正在识别页面…',
  stopping: '正在停止识别…',
  saving: '正在保存教材…',
};
const languages = { en: '英语', ja: '日语', ko: '韩语' };

export function LocalPdfScan({ language }: { language: TrackLanguage }) {
  return <ImportOptions title="扫描与图文识别" summary="PDF · 由 Codex 识别，校对后保存">
    <ScanPanel language={language} />
  </ImportOptions>;
}

function ScanPanel({ language }: { language: TrackLanguage }) {
  const { query, change } = useLocalScan(language);
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('1');
  const first = Number(from);
  const last = Number(to);
  const valid = Number.isInteger(first) && Number.isInteger(last) && first >= 1 && last <= 10000
    && first <= last && last - first < 4;
  const job = query.data?.job;
  const disabled = change.isPending || query.isError;
  return <>
    {query.isPending && <p role="status">正在读取识别任务…</p>}
    {query.isError && <div role="alert">{query.error.message}
      <Button variant="outline" onClick={() => void query.refetch()}>重新读取识别任务</Button>
    </div>}
    {change.isError && <p role="alert">{change.error.message}</p>}
    {job === null && <>
      <p className="text-sm text-ink-muted">按 PDF 实际页码选择连续 1 至 4 页，文件最大 32 MB。确认后在本机渲染，将所选整页图像发送给 Codex，可能消耗模型额度。仅提取文字。</p>
      <div className="grid grid-cols-2 gap-3">
        <Input label="起始页" type="number" min={1} max={10000} value={from} onChange={setFrom} />
        <Input label="结束页" type="number" min={1} max={10000} value={to} onChange={setTo} />
      </div>
      {!valid && <p role="alert">请在第 1 至 10000 页内选择连续 1 至 4 页。</p>}
      <Button disabled={disabled || !valid} onClick={() => change.mutate({ action: 'start', first, last })}>选择扫描 PDF</Button>
    </>}
    {job && <>
      <p className="break-words">{job.filename} · 第 {job.first} 至 {job.last} 页</p>
      {job.phase === 'failed' ? <p role="alert">{job.message}</p>
        : job.phase === 'saved' ? <p role="status">已保存至{languages[job.receipt.data.language]}教材，共 {job.receipt.data.lessons} 课。</p>
        : job.phase === 'review' ? <Review id={job.id} first={job.first} pages={job.pages} disabled={disabled}
          onSave={pages => change.mutate({ action: 'save', id: job.id, pages })} />
        : <p role="status">{messages[job.phase]}</p>}
      {(job.phase === 'rendering' || job.phase === 'running') &&
        <Button disabled={change.isPending} variant="outline" onClick={() => change.mutate({ action: 'stop', id: job.id })}>停止识别</Button>}
      {(job.phase === 'review' || job.phase === 'saved' || job.phase === 'failed') &&
        <Button disabled={disabled} variant="outline" onClick={() => change.mutate({ action: 'discard', id: job.id })}>
          {job.phase === 'review' ? '放弃本次识别' : '完成'}
        </Button>}
    </>}
  </>;
}

function Review({ id, first, pages, disabled, onSave }: {
  id: string; first: number; pages: string[]; disabled: boolean; onSave: (pages: string[]) => void;
}) {
  const { draft, edit } = useScanEdits(id, pages);
  return <div className="space-y-3">
    <p className="text-sm text-ink-muted">请核对文字及阅读顺序。每页保存为一课，按正文自动判断语种。退出应用会丢失未保存的校对。</p>
    {draft.map((text, index) => <label key={first + index} className="block">
      第 {first + index} 页
      <Textarea rows={6} disabled={disabled} value={text} onChange={event => edit(index, event.currentTarget.value)} />
    </label>)}
    <Button disabled={disabled || draft.some(text => !text.trim())} onClick={() => onSave(draft)}>确认保存教材</Button>
  </div>;
}
