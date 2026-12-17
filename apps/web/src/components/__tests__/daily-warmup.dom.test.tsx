import { expect, it } from 'bun:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DrizzleLearnerRepository } from '../../../../gateway/src/infrastructure/drizzle-learner-repository.js';
import type { GatewayDeps } from '../../../../gateway/src/composition/gateway-deps.js';
import { createLearningProgressRoutes } from '../../../../gateway/src/modules/learning-progress/http/learning-progress-routes.js';
import { act, setupDom } from '../toc/__tests__/dom-setup.js';

it('today practice uses real gateway grading and persisted progress without any model or textbook', async () => {
  const dom = await setupDom(true);
  const { useDailyPlanQuery } = await import('../../queries/profile-plan-analysis.js');
  const { useUserProfileStore: users } = await import('../../stores/useUserProfileStore.js');
  const before = users.getState();
  const { DailyWarmupCard } = await import('../today-plan/DailyWarmupCard.js');
  const repo = new DrizzleLearnerRepository(':memory:');
  const routes = createLearningProgressRoutes({ repo } as GatewayDeps);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.pathname.startsWith('/api/learning/plan/')) throw new Error('Unexpected outbound request');
    return routes.request(url.pathname + url.search, init);
  }, { preconnect: original.preconnect });
  function Practice() {
    const { data } = useDailyPlanQuery('student', undefined, 'en');
    return data ? <DailyWarmupCard plan={data} /> : null;
  }
  const waitFor = async (predicate: () => boolean) => {
    for (let i = 0; i < 100 && !predicate(); i++) await act(async () => { await Bun.sleep(10); });
    expect(predicate(), document.body.textContent ?? '').toBe(true);
  };
  const click = async (label: string) => {
    const find = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === label && !b.disabled);
    await waitFor(() => !!find());
    await act(async () => { find()!.click(); });
  };
  try {
    await repo.updateLearnerProfile('student', { studyGoal: 'IELTS', conversationGoal: true });
    await act(async () => { dom.root.render(<QueryClientProvider client={client}><Practice /></QueryClientProvider>); });
    await click('暂停练习');
    await waitFor(() => document.body.textContent?.includes('继续练习') === true);
    await repo.updateLearnerProfile('student', { studyGoal: 'DAILY_CONVERSATION', conversationGoal: true });
    await act(async () => users.setState({ profileLoaded: true, profile: {
      ...before.profile, userId: 'student', targetLanguage: 'en', studyGoal: 'DAILY_CONVERSATION', conversationGoal: true,
    } }));
    await click('继续练习');
    await waitFor(() => document.body.textContent?.includes('暂停练习') === true);
    await act(async () => { await client.invalidateQueries(); });
    expect(document.body.textContent).toContain('保留原目标和进度');
    expect(document.body.textContent).toContain('IELTS');
    const initial = document.body.textContent;
    await click('换一道题');
    await waitFor(() => document.body.textContent !== initial && document.querySelector('[aria-busy=false]') !== null);
    await click('2 分钟');
    await waitFor(() => document.body.textContent?.includes('今日短练习 · 0/1') === true);
    const plan = await repo.getOrCreateDailyStudyPlan('student');
    if (!plan.ok || !plan.value.warmup?.current) throw new Error('missing item');
    await click(plan.value.warmup.current.choices[1]);
    await waitFor(() => document.body.textContent?.includes('短练习已完成') === true);
    const saved = await repo.getOrCreateDailyStudyPlan('student');
    expect(saved.ok && saved.value.warmup?.history[0]?.choice).toBe(1);
    expect(document.querySelector('[role=status]')?.textContent).toContain(saved.ok && saved.value.warmup!.history[0]!.feedback || 'missing');
    expect(document.body.textContent).toContain('保留原目标和进度');
    expect(document.body.textContent).toContain('IELTS');
    await act(async () => users.setState({ profile: { ...users.getState().profile, userId: 'other' } }));
    expect(document.body.textContent).not.toContain('保留原目标和进度');
  } finally {
    dom.teardown();
    users.setState(before);
    client.clear();
    globalThis.fetch = original;
    repo.getRawDb().close();
  }
});
