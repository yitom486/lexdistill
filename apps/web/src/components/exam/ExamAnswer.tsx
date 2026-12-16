import { useState } from 'react';
import type { ExamCommand, ExamItem } from '@lexdistill/protocol';
import { Textarea } from '../ui/textarea.js';
import { Button } from '../ui/button.js';
import { ExamListening, ExamSpeaking } from './ExamAudio.js';

interface Props {
  item: ExamItem;
  pending: boolean;
  submit: (response: ExamCommand['response']) => void;
}

export function ExamAnswer({ item, pending, submit }: Props) {
  const [choice, select] = useState<number>();
  const [text, setText] = useState('');
  const [improvement, setImprovement] = useState('');
  const objective = item.kind === 'objective';
  const choices = objective ? item.options : item.criteria;
  const form = <div className="space-y-3">
    {!objective && <label className="block space-y-2">
      <span>{item.skill === 'writing' ? '我的英文段落' : '回听笔记 · 记下原句和想调整的地方'}</span>
      <Textarea value={text} onChange={e => setText(e.target.value)} disabled={pending} maxLength={6000} rows={4} />
    </label>}
    {!objective && <p>选一个本次想改进的维度</p>}
    <div role="group" aria-label={objective ? '备选答案' : '自评维度'} className="grid gap-2 sm:grid-cols-2">
      {choices.map((label, index) => <Button key={index} disabled={pending} variant={choice === index ? 'amber' : 'outline'}
        aria-pressed={choice === index} onClick={() => select(index)}
        className="h-auto min-h-10 justify-start whitespace-normal text-left">{label}</Button>)}
    </div>
    {!objective && <label className="block space-y-2">
      <span>我确认下次要改进的地方</span>
      <Textarea rows={2} disabled={pending} maxLength={400} value={improvement} onChange={e => setImprovement(e.target.value)} />
    </label>}
    <Button disabled={pending || choice === undefined || (!objective && (!text.trim() || !improvement.trim()))}
      onClick={() => {
        if (choice !== undefined) submit(objective ? { type: 'choice', index: choice } :
          { type: 'reflection', text, criterion: choice, improvement });
      }}>{pending ? '保存中…' : objective ? '提交答案' : '保存自评'}</Button>
  </div>;

  return <div className="space-y-3">
    <p className="text-xs text-ink-muted">{item.skillFocus}</p>
    <p className="whitespace-pre-wrap leading-relaxed">{item.prompt}</p>
    {item.kind === 'objective' && item.script
      ? <ExamListening script={item.script} english={item.goal === 'IELTS'}>{form}</ExamListening>
      : item.skill === 'speaking' ? <ExamSpeaking>{form}</ExamSpeaking> : form}
  </div>;
}
