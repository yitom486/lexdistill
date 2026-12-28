import { formatCheckTime } from './reading-time.js';
import { useState } from 'react';
import type { ReadingProfile } from '@lexdistill/protocol';
import { BookOpenCheck, ChevronDown, ChevronRight } from 'lucide-react';
import { useReadingProfile, type AssessmentScope } from '../../queries/assessment.js';
import { Button } from '../ui/button.js';
import { ReadingContrast } from './ReadingContrast.js';
import { FirstReadingBreakdown } from './FirstReadingBreakdown.js';
import { useAssessmentNavigation } from './useAssessmentNavigation.js';

type Bucket = ReadingProfile['first'];
const value = (b: Bucket) => b.total ? `${b.correct} / ${b.total}` : '暂无记录';
const percent = (v: number) => Math.round(v * 100) + '%';
const groups = { first: '独立首答', repeat: '独立重做', assisted: '用了帮助', unknown: '条件未确认', familiar: '熟悉材料' };

function Metric({ label, count }: { label: string; count: Bucket }) {
  return <div className="space-y-1 rounded-xl bg-surface-dim p-3">
    <dt className="text-xs text-ink-muted">{label}</dt>
    <dd className={count.total ? 'text-xl font-semibold tabular-nums text-ink' : 'text-sm leading-7 text-ink-muted'}>{value(count)}</dd>
  </div>;
}

function TimingComparison({ data }: { data: NonNullable<ReadingProfile['comparison']> }) {
  return <div className="space-y-2 border-t border-line pt-4">
    <h4 className="font-medium">最近一次建议生成前后</h4>
    <p className="text-xs leading-5 text-ink-muted">生成于 {new Date(data.generatedAt).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}。在 {formatCheckTime(data.eligibleAt)} 或之后开卷的独立作答，才计入建议后的对照。无法由此判断是否采纳建议或进步原因。</p>
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm tabular-nums">
        <thead className="text-xs text-ink-muted"><tr><th className="py-1">材料</th><th>建议前</th><th>24 小时后</th></tr></thead>
        <tbody>
          <tr><th className="py-1 font-normal">新材料</th><td>{value(data.before.first)}</td><td>{value(data.after.first)}</td></tr>
          <tr><th className="py-1 font-normal">同题重做</th><td>{value(data.before.repeat)}</td><td>{value(data.after.repeat)}</td></tr>
        </tbody>
      </table>
    </div>
  </div>;
}

function Interpretation({ data: p }: { data: ReadingProfile }) {
  const estimate = p.estimate;
  return <div className="space-y-2 text-sm leading-6 text-ink-soft">
    {p.first.total > 0 && <FirstReadingBreakdown data={p.breakdown} />}
    <ReadingContrast key={p.inputVersion} data={p.breakdown} />
    {estimate ? <p>
      同类新题的平滑估计 {percent(estimate.mean)}，90% 可信区间 {percent(estimate.low)}–{percent(estimate.high)}。
      只采用自报独立首答，题目未校准，不能推断整体水平或考试分数。
    </p> : <p>独立首答不足 3 题，暂不估计。使用提示或重复作答的记录另列。</p>}
    <p className="text-xs leading-5 text-ink-muted">
      用了帮助 {value(p.assisted)} · 条件未确认 {value(p.unknown)} · 熟悉材料 {value(p.familiar)} · 已排除 {p.excluded} 条
    </p>
    <p className="text-xs leading-5 text-ink-muted">跨日新材料距上一次小测交卷至少 24 小时，跨日同题距该题上次作答至少 24 小时。两列均为首答或重做的子集。</p>
  </div>;
}

export function ReadingReport({ scope, onViewPaper }: { scope: AssessmentScope; onViewPaper?: (id: string) => void }) {
  const profile = useReadingProfile(scope);
  const nav = useAssessmentNavigation(scope, onViewPaper);
  const [expanded, setExpanded] = useState(false);
  if (profile.isError) return <p role="alert">无法核对阅读小测记录。{profile.error.message}<Button variant="outline" onClick={() => void profile.refetch()}>重试</Button></p>;
  if (profile.isPending) return <p role="status">正在核对阅读小测…</p>;
  const p = profile.data;
  const action = p.openPaperId ? '继续阅读小测' : p.recommendation === 'fresh' ? '换材料复测'
    : p.recommendation === 'wait' ? '提前练习新题' : p.recommendation === 'exhausted' ? '查看题库' : '开始阅读小测';
  return <article className="space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="space-y-1.5">
        <p className="flex items-center gap-2 text-xs font-semibold text-accent-ink"><BookOpenCheck className="size-4" />
          {p.delayedNew.total ? '已有跨日新材料记录' : p.first.total ? '初步观察 · 待换材料验证' : '待独立首答'}</p>
        <h3 className="text-lg font-semibold text-ink">区分原文反驳与未提及</h3>
        <p className="text-xs text-ink-muted">{p.materials} 篇材料 · {p.days} 个练习日 · 答对数 / 题数</p>
      </div>
      {(!onViewPaper || p.recommendation !== 'exhausted') &&
        <Button disabled={nav.open.isPending || profile.isFetching} onClick={() => {
          if (p.openPaperId) (onViewPaper ?? nav.go)(p.openPaperId);
          else if (p.recommendation === 'exhausted') nav.go(null);
          else nav.check();
        }}>{action}<ChevronRight className="size-4" /></Button>}
    </header>
    {nav.open.isError && <p role="alert" className="text-sm text-destructive">{nav.open.error.message} 请核对试卷记录。</p>}
    {p.recommendation === 'wait' && p.nextCheckAt && <p className="text-sm text-ink-muted">
      建议 {formatCheckTime(p.nextCheckAt)} 后复测。还有 {p.remaining} 篇新材料，提前练习会消耗新题。</p>}
    {p.recommendation === 'exhausted' && <p className="text-sm text-ink-muted">剩余新材料不足三篇，可以回看原卷或重做。</p>}
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <Metric label="自报独立首答" count={p.first} /><Metric label="独立重做" count={p.repeat} />
      <Metric label="跨日新材料" count={p.delayedNew} /><Metric label="跨日同题" count={p.delayedSame} />
    </dl>
    <Interpretation data={p} />
    {p.comparison && <TimingComparison data={p.comparison} />}
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
      <p className="text-xs text-ink-muted">本机估计 · {p.algorithmId} {p.algorithmVersion} · {p.inputVersion.slice(0, 8)}</p>
      {p.refs.length > 0 && <Button size="sm" variant="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起依据' : '查看小测依据'}<ChevronDown className="size-4" /></Button>}
    </div>
    {expanded && <div className="space-y-2">
      <p className="text-xs text-ink-muted">最近 {p.refs.length} 条（UTC 日期）。点击可核对原题{!onViewPaper && '，或暂停有争议的题目统计'}。</p>
      <ol className="grid gap-2 sm:grid-cols-2">
        {p.refs.map((ref, i) => <li key={ref.ref}>
          <Button variant="ghost" className="h-auto w-full flex-wrap justify-start whitespace-normal py-2"
            aria-label={'打开依据 ' + (i + 1)} onClick={() => onViewPaper ? onViewPaper(ref.paperId) : nav.go(ref.paperId, ref.ordinal)}>
            {ref.day} · 第 {ref.ordinal + 1} 题 · {groups[ref.group]}{ref.delayed ? ' · 跨日' : ''} · {ref.correct ? '答对' : '答错'}
            <ChevronRight className="size-3" />
          </Button>
        </li>)}
      </ol>
    </div>}
  </article>;
}
