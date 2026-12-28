import { useMutation } from '@tanstack/react-query';
import { NextPracticeSchema, PracticeSetSize } from '@lexdistill/protocol';
import { PracticeOffer } from './PracticeOffer.js';
import { assessmentSuggestion, scoped, type AssessmentScope } from '../../queries/assessment.js';
import { Button } from '../ui/button.js';
import { useAssessmentNavigation } from './useAssessmentNavigation.js';

function useNextPractice(scope: AssessmentScope, onOpen?: (id: string) => void) {
  const nav = useAssessmentNavigation(scope, onOpen);
  const preview = useMutation({
    networkMode: 'always', gcTime: 0, retry: false,
    mutationFn: async () => scoped(scope, NextPracticeSchema.parse(await assessmentSuggestion(scope, 'next'))),
  });
  const plan = preview.data?.plan;
  const busy = preview.isPending || nav.open.isPending;
  const refresh = () => {
    if (busy) return;
    nav.open.reset();
    preview.mutate();
  };
  const confirm = () => {
    if (!busy && plan) nav.startRecommended(plan);
  };
  return { plan, busy, refresh, confirm, open: nav.open, preview };
}

export function NextPractice({ scope, onOpen }: { scope: AssessmentScope; onOpen?: (id: string) => void }) {
  const { plan, busy, refresh, confirm, open, preview } = useNextPractice(scope, onOpen);
  return <section aria-label="下一组练习" className="space-y-3 rounded-xl bg-surface-dim p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-semibold">下一组练习</h4>
      <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>
        {preview.isPending ? '正在选题…' : preview.isIdle ? '推荐下一组' : '刷新推荐'}</Button>
    </div>
    <p className="text-xs leading-5 text-ink-muted">从可凑齐 {PracticeSetSize} 篇未开卷材料的分项中，优先选原题重做仍错或换材料后表现不稳的考点。只查本机题库。</p>
    {preview.isError && <p role="alert">{preview.error.message}</p>}
    {preview.isSuccess && !plan && <p>暂无需要推荐的分项。可以从题库自由选题。</p>}
    {plan && <>
      <PracticeOffer plan={plan} busy={busy} confirm={confirm} />
      {open.isError && <p role="alert">{open.error.message} 请先核对试卷记录，再刷新推荐。</p>}
    </>}
  </section>;
}
