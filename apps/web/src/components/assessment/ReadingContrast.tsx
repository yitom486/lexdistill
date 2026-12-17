import { useState } from 'react';
import type { ReadingBreakdown } from '@lexdistill/protocol';
import { Button } from '../ui/button.js';

export function ReadingContrast({ data }: { data: ReadingBreakdown }) {
  const [revealed, setRevealed] = useState(false);
  if (!data.falseAsMissing && !data.missingAsFalse) return null;
  return <section className="space-y-2 rounded-xl bg-surface-dim p-4" aria-label="对比反驳与未提及">
    <p className="text-xs font-semibold text-accent-ink">本机例句 · 不计分</p>
    <h4 className="font-medium text-ink">读完原文，哪句话能被直接推翻？</h4>
    <p className="font-serif text-lg leading-7 text-ink" lang="en">Mina packed exactly two red apples for lunch.</p>
    <ol className="list-decimal space-y-1 pl-5" lang="en">
      <li>Mina packed three red apples for lunch.</li>
      <li>Mina bought the apples on Monday.</li>
    </ol>
    <Button variant="outline" size="sm" aria-expanded={revealed} onClick={() => setRevealed(!revealed)}>
      {revealed ? '收起判断依据' : '对照判断依据'}
    </Button>
    {revealed && <div className="space-y-1">
      <p><strong>第一句是反驳。</strong>原文说恰好两个红苹果，和三个冲突。</p>
      <p><strong>第二句是未提及。</strong>原文没有说明购买日期，无法确定是不是周一。</p>
      <p>换一篇文章时，先划出能否定陈述的原句。如果找不到，再看原文有没有足够的信息支持陈述。</p>
    </div>}
  </section>;
}
