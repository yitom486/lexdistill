import { useState } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import { Button } from '../components/ui/button.js';
import { Input } from '../components/ui/input.js';
import { Textarea } from '../components/ui/textarea.js';
import type { Card } from './deck.js';

export function AddCard({ pending, onCancel, onAdd }: {
  pending: boolean;
  onCancel: () => void;
  onAdd: (card: Card) => void;
}) {
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  return (
    <form className="flex flex-col gap-6" onSubmit={e => {
      e.preventDefault();
      if (!pending && front.trim() && back.trim()) {
        onAdd({ id: crypto.randomUUID(), front: front.trim(), back: back.trim() });
      }
    }}>
      <header className="flex items-center gap-2">
        <Button type="button" aria-label="返回复习" variant="ghost" size="icon" className="size-11"
          disabled={pending} onClick={onCancel}><ArrowLeft /></Button>
        <h1 className="text-xl font-semibold">添加卡片</h1>
      </header>
      <Input label="正面" value={front} onChange={setFront} maxLength={120} placeholder="单词或问题" required />
      <label className="space-y-2 text-sm">
        <span>背面</span>
        <Textarea rows={5} value={back} maxLength={500} onChange={e => setBack(e.target.value)}
          placeholder="释义、答案或例句" required />
      </label>
      <Button size="lg" className="h-14" disabled={pending || !front.trim() || !back.trim()}>
        <Plus size={18} />保存到本机
      </Button>
    </form>
  );
}
