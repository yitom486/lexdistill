import { useQuery } from '@tanstack/react-query';
import { TodayPracticeSchema } from '@lexdistill/protocol';
import { assessmentKey, assessmentSuggestion, scoped, type AssessmentScope } from '../../queries/assessment.js';
import { PracticeOffer } from '../assessment/PracticeOffer.js';
import { useAssessmentNavigation } from '../assessment/useAssessmentNavigation.js';
import { Button } from '../ui/button.js';

const conditions = { 'declared-solo': '自报独立', assisted: '使用帮助', unknown: '条件未确认' };

function useTodayPractice(scope: AssessmentScope, onOpen?: (id: string) => void) {
  const nav = useAssessmentNavigation(scope, onOpen);
  const query = useQuery({
    queryKey: [...assessmentKey(scope), 'today-practice'],
    retry: false, networkMode: 'always', gcTime: 0, staleTime: 0,
    queryFn: async ({ signal }) => scoped(scope, TodayPracticeSchema.parse(
      await assessmentSuggestion(scope, 'today', signal))),
    refetchInterval: q => {
      const data = q.state.data;
      if (!data || q.state.status !== 'success') return false;
      const midnight = Date.parse(data.day + 'T00:00:00Z') + 86_400_000;
      const next = data.result.state === 'suggested' && data.result.plan.status === 'waiting' &&
        data.result.plan.eligibleAt ? Math.min(Date.parse(data.result.plan.eligibleAt), midnight) : midnight;
      return Math.max(1000, next - Date.now());
    },
  });
  const refresh = () => {
    nav.open.reset();
    void query.refetch();
  };
  return { nav, query, refresh };
}

export function TodayPracticeCard({ scope, onViewPaper }: { scope: AssessmentScope; onViewPaper?: (id: string) => void }) {
  const { nav, query, refresh } = useTodayPractice(scope, onViewPaper);
  const busy = nav.open.isPending || query.isFetching;
  if (query.isError) return <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
    今日加练暂时无法读取。<Button size="sm" variant="outline" disabled={busy} onClick={refresh}>重试加练</Button>
  </div>;
  if (!query.data || query.data.result.state === 'none') return null;
  const { result, day } = query.data;
  return <section aria-label="今日加练" className="space-y-2 rounded-2xl border border-line-hairline bg-surface p-5 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold text-ink">今日加练</h2>
      <span className="text-xs text-ink-muted">可选 · 交卷计入今日做题量</span>
    </div>
    {result.state === 'suggested' && <>
      <PracticeOffer key={result.plan.token ?? result.plan.status} plan={result.plan} busy={busy}
        confirm={() => nav.startRecommended(result.plan, day)} collapsible />
      {nav.open.isError && <p role="alert">{nav.open.error.message} 请刷新核对。</p>}
      {(nav.open.isError || result.plan.status !== 'ready') &&
        <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>刷新加练</Button>}
      {!onViewPaper && result.plan.status === 'short' &&
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => nav.go(null)}>前往题库</Button>}
    </>}
    {result.state === 'resume' && <div className="flex flex-wrap items-center justify-between gap-2">
      <p>上次推荐的练习还有一份未交卷。</p>
      <Button size="sm" disabled={busy} onClick={() => (onViewPaper ?? nav.go)(result.paperId)}>继续加练</Button>
    </div>}
    {result.state === 'submitted' && <div className="flex flex-wrap items-center justify-between gap-2">
      <p>加练已交卷 · {conditions[result.assistance]} · {result.total
        ? '有效题目答对 ' + result.correct + '/' + result.total : '本卷题目均已暂停统计'}</p>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => (onViewPaper ?? nav.go)(result.paperId)}>查看加练复盘</Button>
    </div>}
  </section>;
}
