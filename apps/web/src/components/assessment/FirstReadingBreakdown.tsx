import type { ReadingBreakdown } from '@lexdistill/protocol';

const labels = { supported: '原文支持', contradicted: '原文反驳', missing: '未提及' };

export function FirstReadingBreakdown({ data }: { data: ReadingBreakdown }) {
  return <section className="space-y-2 border-t border-line pt-3 text-sm">
    <h4 className="font-medium text-ink">按原文关系看独立首答</h4>
    <dl className="grid gap-2 sm:grid-cols-3">
      {(['supported', 'contradicted', 'missing'] as const).map(kind => {
        const { total, correct } = data[kind];
        return <div key={kind} className="space-y-1">
          <dt className="text-xs text-ink-muted">{labels[kind]}</dt>
          <dd className="tabular-nums text-ink-soft">{total ? `答对 ${correct} / ${total} 题` : '暂无独立首答'}</dd>
        </div>;
      })}
    </dl>
    {data.falseAsMissing !== null && <p>反驳题中，有 {data.falseAsMissing} 题判成未提及。</p>}
    {data.missingAsFalse !== null && <p>未提及的题中，有 {data.missingAsFalse} 题判成反驳。</p>}
  </section>;
}
