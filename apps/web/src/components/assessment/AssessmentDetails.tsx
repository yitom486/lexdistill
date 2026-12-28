import type { AssessmentContent, AssessmentPaper, AssessmentProvenance, LibraryItem } from '@lexdistill/protocol';
import { EvidenceDecision } from './EvidenceDecision.js';
import { modeName, questionKind, questionLabel, skillLabel } from './assessment-labels.js';

const status = { pending: '待审', approved: '可用', excluded: '已停用' };
const rights = new Map([['authorized', '获授权'], ['original', '本人原创'], ['open', '开放许可']]);

export function LibraryDetails({ item, selected = false }: { item: LibraryItem; selected?: boolean }) {
  const source = item.origins[0]!;
  const title = questionLabel(source.provenance.kind, source.id, source.externalId);
  return <>
    <span className="min-w-0 space-y-1 break-all">
      <span className="block font-medium">{title} · {questionKind[item.type]} · {skillLabel(item.skillId)} {item.level}</span>
      {item.origins.map(({ id, provenance, revision, externalId }) => <span key={id} className="block text-xs text-ink-muted">
        {provenance.label} · {id !== source.id && questionLabel(provenance.kind, id, externalId) + ' · '}第 {revision} 版 · {rights.get(provenance.rights) ?? provenance.rights} {provenance.url} {provenance.model}
      </span>)}
    </span>
    <span className="shrink-0 text-xs text-ink-soft">{selected ? '已选' : status[item.state]} · 已答 {item.practiceCount} 次</span>
  </>;
}

export function DraftDetails({ content: q, provenance: p, conflict }: {
  content: AssessmentContent; provenance: AssessmentProvenance; conflict: string | null;
}) {
  return <>
    <p className="text-xs text-ink-muted">{p.label} · {p.model} · {skillLabel(q.skillId)} {q.level}</p>
    {p.url && <p className="break-all text-xs text-ink-muted">{p.url}</p>}
    {q.passage && <p className="whitespace-pre-wrap font-serif text-lg leading-8">{q.passage}</p>}
    <h4 className="whitespace-pre-wrap font-semibold">{q.prompt}</h4>
    {q.type === 'choice' && <ol>{q.options.map((o,i) => <li key={i}>{String.fromCharCode(65 + i)}. {o}</li>)}</ol>}
    <div className="space-y-1 rounded-xl bg-surface-dim p-3">
      <p className="font-semibold">参考答案 {q.type === 'choice' ? q.answer : q.answers.join(' / ')}</p>
      {p.evidence?.quote && <p>原文依据 · {p.evidence.quote}</p>}
      <p>{q.explanation}</p>
    </div>
    {conflict && <p role="alert" className="text-destructive">{conflict} 请弃用此题。</p>}
  </>;
}

export function ReviewDetails({ paper, index }: {
  paper: Extract<AssessmentPaper, {status: 'submitted'}>; index: number;
}) {
  const result = paper.review[index]!;
  return <>
    <p className="break-words font-semibold">{result.correct ? '回答正确' : '再核对一下'} · 我的答案 {paper.answers[index]} · 参考答案 {result.answer}</p>
    {result.variants && <p className="break-words">还接受 {result.variants.join('、')}</p>}
    {result.evidence?.quote && <p className="break-words text-ink-muted">原文依据 · {result.evidence.quote}</p>}
    <p className="whitespace-pre-wrap break-words">{result.explanation}</p>
  </>;
}

export function OfflinePaperReview({ paper }: { paper: Extract<AssessmentPaper, { status: 'submitted' }> }) {
  return <article className="space-y-4">
    <h3 className="text-lg font-semibold">{paper.syllabus?.title ?? modeName[paper.mode]} · 得分 {paper.score.earned} / {paper.score.possible}</h3>
    {paper.items.map((item, index) => <section key={item.versionId} className="surface-card space-y-3 break-words rounded-2xl p-5">
      <p className="text-xs text-ink-muted">第 {index + 1} 题 · {item.source} · 第 {item.sourceRevision} 版
        {item.state === 'excluded' && ' · 已移出画像统计'}</p>
      {item.passage && <p lang={paper.language} className="whitespace-pre-wrap font-serif leading-8">{item.passage}</p>}
      <h4 lang={paper.language} className="whitespace-pre-wrap font-semibold">{item.prompt}</h4>
      {item.options && <ol>{item.options.map((option, i) => <li key={i}>{String.fromCharCode(65 + i)}. {option}</li>)}</ol>}
      <div className="space-y-2 rounded-xl bg-surface-dim p-4 text-sm leading-6">
        <ReviewDetails paper={paper} index={index} />
      </div>
      <EvidenceDecision paper={paper} ordinal={index} />
    </section>)}
  </article>;
}
