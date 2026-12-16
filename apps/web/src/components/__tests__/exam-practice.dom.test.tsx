import { expect, it } from 'bun:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DrizzleLearnerRepository } from '../../../../gateway/src/infrastructure/drizzle-learner-repository.js';
import type { GatewayDeps } from '../../../../gateway/src/composition/gateway-deps.js';
import { createLearningProgressRoutes } from '../../../../gateway/src/modules/learning-progress/http/learning-progress-routes.js';
import { act, setupDom } from '../toc/__tests__/dom-setup.js';

it('keeps goal-specific reviews separate, rejects false receipts and requires completed listening playback', async () => {
  const dom = await setupDom(true);
  const repo = new DrizzleLearnerRepository(':memory:');
  const routes = createLearningProgressRoutes({ repo } as GatewayDeps);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const original = globalThis.fetch;
  const { speechStudio } = await import('../../utils/audio.js');
  const speak = speechStudio.speak;
  let failPlayback = true;
  let falseReceipt = true;
  let altered = true;
  speechStudio.speak = async (_text, opts) => {
    if (failPlayback) opts?.onError?.(new Error('unavailable'));
    else opts?.onEnd?.();
  };
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.pathname.startsWith('/api/learning/exam/')) throw new Error('Unexpected outbound request');
    if (init?.method === 'POST' && falseReceipt) return Response.json({ success: true });
    const res = await routes.request(url.pathname + url.search, init);
    if (init?.method === 'POST' && altered) {
      const saved = await res.json();
      saved.item.prompt = 'Unrelated question';
      return Response.json(saved);
    }
    return res;
  }, { preconnect: original.preconnect });
  const text = () => dom.container.textContent ?? '';
  const wait = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await act(async () => { await Bun.sleep(10); });
    expect(check(), text()).toBe(true);
  };
  const button = (name: string) => [...dom.container.querySelectorAll('button')].find(b => b.textContent === name && !b.disabled);
  const click = async (name: string) => {
    await wait(() => !!button(name));
    await act(async () => { button(name)!.click(); });
  };
  try {
    const { ExamPracticeCard } = await import('../exam/ExamPracticeCard.js');
    const render = async (goal: string) => act(async () => {
      dom.root.render(<QueryClientProvider client={client}><ExamPracticeCard userId="owner" goal={goal} /></QueryClientProvider>);
    });
    await repo.updateLearnerProfile('owner', { targetLanguage: 'en', studyGoal: 'IELTS', examTargetScore: 7 });
    await render('CET6');
    expect(text()).toBe('');
    await render('IELTS');
    await click('打开专项');
    await click('阅读 · 信息判断');
    expect(text()).toContain('目标分 7');
    await click('True');
    await click('提交答案');
    await wait(() => text().includes('回执'));
    expect(text()).not.toContain('参考答案');
    falseReceipt = false;
    await click('提交答案');
    await wait(() => text().includes('题面') || text().includes('Unrelated question'));
    expect(text()).not.toContain('Unrelated question');
    expect(text()).toContain('题面');
    altered = false;
    await click('提交答案');
    await wait(() => text().includes('参考答案'));
    expect(repo.examBoard('owner', 'IELTS').latest[0]?.round).toBe(1);
    expect(text()).toContain('供电方式');
    await click('再练一次');
    await click('Not Given');
    await click('提交答案');
    await wait(() => text().includes('回答正确'));
    await click('上一轮');
    await wait(() => text().includes('供电方式') && text().includes('第 1 轮'));
    await click('听力 · 单项选择');
    expect(text()).not.toContain('nine forty');
    await click('播放听力');
    await wait(() => text().includes('播放失败'));
    expect(button('9:40')).toBeUndefined();
    failPlayback = false;
    await click('播放听力');
    await click('9:40');
    await click('提交答案');
    await wait(() => text().includes('nine forty'));
    await click('口语 · Part 1 日常问答');
    expect(text()).toContain('仅在本机');
    expect(button('保存自评')).toBeUndefined();
    await repo.updateLearnerProfile('owner', { targetLanguage: 'ja', studyGoal: 'JLPT_N2' });
    await render('JLPT_N2');
    await click('打开专项');
    await click('语法 · 句子填空');
    expect(text()).not.toContain('目标分 7');
    await click('にもかかわらず');
    await click('提交答案');
    await wait(() => text().includes('回答正确'));
    expect(text()).not.toContain('IELTS');
  } finally {
    dom.teardown();
    client.clear();
    globalThis.fetch = original;
    speechStudio.speak = speak;
    repo.getRawDb().close();
  }
}, 20000);
