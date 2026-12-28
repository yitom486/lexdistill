import { modeName } from './assessment-labels.js';
import { OfflinePaperReview, ReviewDetails } from './AssessmentDetails.js';
import { useTutorQuestionBoundary } from '../../hooks/useQuestionTutorContext.js';
import { useStudySessionStore } from '../../stores/useStudySessionStore.js';
import { useState } from 'react';
import { ArrowLeft, ArrowRight, Check, RotateCcw, Save, X } from 'lucide-react';
import { assessmentTutorType, type AssessmentPaper } from '@lexdistill/protocol';
import { useAssessmentPaper, type AssessmentScope } from '../../queries/assessment.js';
import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';
import { Input } from '../ui/input.js';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group.js';
import { useAssessmentNavigation } from './useAssessmentNavigation.js';
import { EvidenceDecision } from './EvidenceDecision.js';
import { CoachPanel } from './CoachPanel.js';
import { DraftComparison, assistance } from './DraftComparison.js';
import { usePaperDraft } from './usePaperDraft.js';



export function AssessmentPaperView({ scope, id, ordinal }: { scope: AssessmentScope; id: string; ordinal: number }) {
  const query = useAssessmentPaper(scope, id);
  const nav = useAssessmentNavigation(scope);
  return <section className="space-y-4" aria-label="答卷">
    <Button variant="ghost" size="sm" onClick={() => nav.go(null)}><ArrowLeft className="size-4" />返回题库</Button>
    {query.isPending && <p role="status">正在读取试卷…</p>}
    {query.isError && <p role="alert">试卷读取失败。{query.error.message}<Button variant="outline" onClick={() => void query.refetch()}>重试</Button></p>}
    {query.isSuccess && <PaperEditor key={query.data.id} paper={query.data} ordinal={ordinal} reload={() => void query.refetch()} />}
  </section>;
}

export function PaperEditor({ paper, ordinal, reload, onLocalOpen }: {
  paper: AssessmentPaper; ordinal: number; reload: () => void; onLocalOpen?: (id: string) => void;
}) {
  const nav = useAssessmentNavigation(paper, onLocalOpen);
  const [index, setIndex] = useState(() => paper.items[ordinal] ? ordinal : 0);
  useTutorQuestionBoundary(JSON.stringify([paper.id, index]));
  const { input, answer, update, submit, save, writeFailed, dirty, complete, conflict, resolve } = usePaperDraft(paper);
  const item = paper.items[index]!;
  const reviewed = paper.status === 'submitted';
  const result = reviewed ? paper.review[index] : undefined;
  const disabled = reviewed || save.isPending || Boolean(conflict);
  const key = (i: number) => String.fromCharCode(65 + i);
  const count = input.answers.filter(a => a.trim()).length;

  const repeat = reviewed && paper.mode === 'check' && <div className="flex flex-wrap items-center gap-2">
    {paper.items.some(q => q.state !== 'approved')
      ? <p className="text-sm text-ink-muted">原卷有题目已停用，请改用新材料。</p>
      : <Button variant="outline" disabled={nav.open.isPending} onClick={() => nav.check(paper.id)}><RotateCcw className="size-4" />重做本卷</Button>}
    {!onLocalOpen && <Button onClick={nav.report}>查看下次复测建议</Button>}
    {nav.open.isError && <p role="alert" className="text-sm text-destructive">{nav.open.error.message} 请核对是否有未交卷的阅读小测。</p>}
  </div>;
  if (onLocalOpen && paper.status === 'submitted') return <>
    {conflict && <DraftComparison paper={paper} local={conflict} resolve={resolve} />}
    <OfflinePaperReview paper={paper} />
    {repeat}
  </>;
  return <article className="space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="text-xs font-semibold text-accent-ink">{modeName[paper.mode]} · {reviewed ? '交卷复盘' : '整卷作答'}</p>
        <h2 className="mt-1 text-2xl font-semibold tracking-tight text-ink">
          {reviewed ? `答对 ${paper.review.filter(r => r.correct).length} / ${paper.count} 题` : `第 ${index + 1} 题`}
        </h2>
      </div>
      <p className="text-sm text-ink-muted">{reviewed ? assistance[paper.assistance] : `已答 ${count} / ${paper.count} 题 · 交卷后查看解析`}</p>
    </header>
    {conflict && <DraftComparison paper={paper} local={conflict} resolve={resolve} />}
    {paper.syllabus && <p className="break-words text-sm text-ink-muted">
      {paper.syllabus.title} · {paper.syllabus.version} · {paper.syllabus.source}
      {reviewed && <span className="ml-3 font-semibold text-accent-ink">得分 {paper.score.earned} / {paper.score.possible}</span>}
    </p>}
    <div className="flex flex-wrap gap-1.5" aria-label="题号">
      {input.answers.map((ans, i) => <Button key={i} size="sm" variant={i === index ? 'default' : 'outline'}
        aria-label={`第 ${i + 1} 题`}
        aria-description={reviewed ? paper.review[i]?.correct ? '答对' : '答错' : ans.trim() ? '已答' : '未答'}
        aria-current={i === index ? 'step' : undefined} onClick={() => setIndex(i)}>
        {i + 1}{reviewed && !paper.review[i]?.correct ? <X className="size-3.5" aria-hidden /> :
          ans.trim() && <Check className="size-3" aria-hidden />}
      </Button>)}
    </div>
    <div className="surface-card space-y-5 rounded-2xl p-5 sm:p-7">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        <Badge variant="secondary">{item.type === 'choice' ? '单选' : '填空'}</Badge>
        <span className="break-all">{item.source} · 第 {item.sourceRevision} 版</span>
      </div>
      {item.state === 'excluded' && <p role="status" className="text-sm text-accent-ink">本题已移出画像统计，原卷仍保留。</p>}
      {item.passage && <p lang={paper.language} className="whitespace-pre-wrap break-words border-l-2 border-line-accent pl-5 font-serif text-lg leading-8 text-ink">{item.passage}</p>}
      <h3 lang={paper.language} className="whitespace-pre-wrap break-words text-base font-semibold leading-7 text-ink">{item.prompt}</h3>
      {item.options ? <ToggleGroup key={index} className="grid gap-2 sm:grid-cols-2" aria-label="备选答案"
        disabled={disabled} value={input.answers[index] ? [input.answers[index]!] : []}
        onValueChange={values => { if (values[0]) answer(index, String(values[0])); }}>
        {item.options.map((option, i) => <ToggleGroupItem key={key(i)} value={key(i)} aria-label={`${key(i)}. ${option}`} className="min-w-0 text-left disabled:opacity-100">
          <span className="font-mono text-accent-ink">{key(i)}</span><span className="min-w-0 break-words">{option}</span>
        </ToggleGroupItem>)}
      </ToggleGroup> : <Input key={index} aria-label="我的答案" label="我的答案" maxLength={500} disabled={disabled}
        value={input.answers[index] ?? ''} onChange={value => answer(index, value)} />}
      {reviewed && result && <div className="space-y-2 rounded-xl bg-surface-dim p-4 text-sm leading-6 text-ink-soft">
        <ReviewDetails paper={paper} index={index} />
        <Button variant="outline" size="sm" onClick={() => useStudySessionStore.getState().openTutor({
          id: JSON.stringify([paper.id, index]), questionType: assessmentTutorType(item),
          questionText: item.prompt, passage: item.passage ?? undefined,
          options: item.options?.map((text, i) => ({ key: key(i), text })),
          userAnswer: paper.answers[index], correctAnswer: result.answer,
          skillTag: item.passage ? '阅读理解' : item.type === 'choice' ? '选择题' : '填空题',
          explanation: [result.explanation, result.evidence?.quote, result.variants?.join('、')].filter(Boolean).join('\n'),
        })}>追问本题</Button>
        <EvidenceDecision key={index} paper={paper} ordinal={index} />
      </div>}
      <div className="flex justify-between gap-2">
        <Button variant="ghost" disabled={index === 0} onClick={() => setIndex(index - 1)}><ArrowLeft className="size-4" />上一题</Button>
        {index < paper.count - 1 && <Button variant="outline" onClick={() => setIndex(index + 1)}>下一题<ArrowRight className="size-4" /></Button>}
      </div>
    </div>

    {!reviewed && <div className="space-y-3">
      <p className="text-sm text-ink-soft">本轮是否借助了翻译、提示或他人讲解？这项自报只用于区分练习条件。</p>
      <ToggleGroup className="flex-wrap" aria-label="作答条件" disabled={disabled || paper.assistance === 'assisted'}
        value={[input.assistance]} onValueChange={values => {
          const value = values[0];
          if (value === 'assisted' || value === 'declared-solo' || value === 'unknown') update({ assistance: value });
        }}>
        {Object.entries(assistance).map(([key, name]) => <ToggleGroupItem key={key} value={key}>{name}</ToggleGroupItem>)}
      </ToggleGroup>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-xs text-ink-muted" role="status">
          {conflict ? '请先核对差异' : save.isPending ? '正在保存…' : writeFailed ? '本机暂存失败，请保存到学习库' : dirty ? '本机暂存中，尚未写入学习库' : paper.revision > 0 ? '草稿已保存到学习库' : ''}
        </span>
        <Button variant="outline" disabled={disabled || !dirty} onClick={() => submit('draft')}><Save className="size-4" />保存草稿</Button>
        <Button disabled={disabled || !complete} onClick={() => submit('submit')}>交卷并查看解析</Button>
      </div>
      {save.isError && !conflict && (dirty || save.variables.action === 'submit') && <p role="alert" className="text-sm text-destructive">保存未确认。{save.error.message}
        <Button variant="outline" onClick={reload}>核对回执</Button></p>}
    </div>}
    {reviewed && <CoachPanel paper={paper} />}
    {repeat}
  </article>;
}
