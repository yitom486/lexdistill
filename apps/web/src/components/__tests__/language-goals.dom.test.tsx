import { expect, it } from 'bun:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../toc/__tests__/dom-setup.js';

it('edits a saved language track without copying levels, goals or counters from another track', async () => {
  if (!process.env['LEXDISTILL_GOAL_DOM']) {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEXDISTILL_GOAL_DOM: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    if (code !== 0) throw new Error(stderr);
    return;
  }
  const dom = await setupDom(true);
  const { UserProfileModal } = await import('../UserProfileModal.js');
  const { useUserProfileStore: store } = await import('../../stores/useUserProfileStore.js');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const ja = { ...store.getState().profile, targetLanguage: 'ja', studyGoal: 'JLPT_N2', conversationGoal: false,
    dailyGoalCards: 39, wordLevelFilter: ['N4'], examTargetScore: 130, examDate: '2027-06-01', learnerLevel: 'INTERMEDIATE' };
  let payload: unknown;
  let reject = true;
  globalThis.fetch = Object.assign(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (String(_url).endsWith('?lang=ko')) return Response.json({ profile: {
      ...store.getState().profile, targetLanguage: 'ko', studyGoal: 'TOPIK_I', wordLevelFilter: ['N5'],
    } });
    if (init?.method !== 'POST') return Response.json({ profile: { ...ja, conversationGoal: !reject } });
    payload = JSON.parse(String(init.body));
    return reject ? Response.json({}, { status: 500 }) : Response.json({ ...ja, conversationGoal: true });
  }, { preconnect: original.preconnect });
  const waitFor = async (predicate: () => boolean) => {
    for (let i = 0; i < 100 && !predicate(); i++) await act(async () => { await Bun.sleep(10); });
    expect(predicate()).toBe(true);
  };
  const click = async (label: string) => {
    const find = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes(label) && !b.disabled);
    await waitFor(() => !!find());
    await act(async () => { find()!.click(); });
  };
  try {
    store.getState().setProfileModalOpen(true);
    await act(async () => { dom.root.render(<QueryClientProvider client={client}><UserProfileModal /></QueryClientProvider>); });
    const jlptGroup = () => document.querySelector<HTMLElement>('[role=group][aria-label="生词等级范围"]');
    expect(!!jlptGroup()).toBe(false);
    await click('韩语');
    await waitFor(() => document.body.textContent?.includes('TOPIK I') ?? false);
    expect(!!jlptGroup()).toBe(false);
    await click('保存学情配置');
    await waitFor(() => !!payload);
    expect(payload).toMatchObject({ targetLanguage: 'ko' });
    expect(payload).not.toHaveProperty('wordLevelFilter');
    payload = undefined;
    await click('日语');
    await waitFor(() => document.querySelector<HTMLInputElement>('input[type=date]')?.value === ja.examDate);
    expect(document.querySelector<HTMLInputElement>('input[type=number]')?.value).toBe('130');
    expect(jlptGroup()?.querySelector('[aria-pressed=true]')?.textContent).toBe('N4');
    const restore = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === '恢复自动');
    expect(restore()?.disabled).toBe(false);
    await click('恢复自动');
    expect(restore()?.disabled).toBe(true);
    expect(jlptGroup()?.querySelectorAll('[aria-pressed=true]')).toHaveLength(0);
    await act(async () => {
      Array.from(jlptGroup()!.querySelectorAll('button')).find(b => b.textContent === 'N4')!.click();
    });
    expect(restore()?.disabled).toBe(false);
    await act(async () => {
      Array.from(jlptGroup()!.querySelectorAll('button')).find(b => b.textContent === 'N5')!.click();
    });
    // A progress refresh can arrive while a different language is being edited.
    await act(async () => {
      store.setState({ profile: { ...store.getState().profile, totalCardsReviewed: 4 } });
    });
    expect(jlptGroup()?.querySelectorAll('[aria-pressed=true]')).toHaveLength(2);
    await act(async () => { document.querySelector<HTMLElement>('[role=switch]')!.click(); });
    await click('保存学情配置');
    await waitFor(() => !!payload);
    expect(store.getState().isProfileModalOpen).toBe(true);
    expect(store.getState().profile.targetLanguage).toBe('en');
    expect(payload).toMatchObject({ targetLanguage: 'ja', studyGoal: 'JLPT_N2', learnerLevel: 'INTERMEDIATE',
      dailyGoalCards: 39, wordLevelFilter: ['N4', 'N5'], examDate: '2027-06-01', examTargetScore: 130, conversationGoal: true });
    reject = false;
    await click('保存学情配置');
    await waitFor(() => !store.getState().isProfileModalOpen);
    expect(store.getState().profile.targetLanguage).toBe('ja');
  } finally {
    globalThis.fetch = original;
    dom.teardown();
    client.clear();
  }
}, 20_000);
