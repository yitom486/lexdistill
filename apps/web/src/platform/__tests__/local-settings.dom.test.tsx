import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('断网时设置仍能切换主语种，保存冲突保留草稿，回执恢复目标语种进度', async () => {
  if (process.env['LEX_SETTINGS_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_SETTINGS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? out + err : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient();
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const requests: string[] = [];
  const writes: unknown[] = [];
  const ja = progressFixture('ja', 6);
  const ko = progressFixture('ko', 2);
  let active = progressFixture('en', 1);
  const invoke = async (name: string, args: { language?: string; edit?: unknown } = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return args.language === 'ja' ? ja : args.language === 'ko' ? ko : active;
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_save_profile') {
      writes.push(args.edit);
      if (writes.length === 1) throw '学习设置已变化，请关闭后重新打开再修改。';
      active = writes.length === 2 ? ja : ko;
      return active;
    }
    return false;
  };
  const wait = async (predicate: () => boolean) => {
    for (let i = 0; i < 150 && !predicate(); i++) await act(async () => { await Bun.sleep(10); });
    expect(predicate()).toBe(true);
  };
  const click = async (text: string) => {
    const button = () => Array.from(doc.querySelectorAll<HTMLButtonElement>(
      doc.querySelector('[role="dialog"]') ? '[role="dialog"] button' : 'button',
    )).find(b => b.textContent?.includes(text) && !b.disabled);
    await wait(() => !!button());
    await act(async () => button()!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async url => { requests.push(String(url)); return Response.error(); }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } } });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const { useUserProfileStore: users } = await import('../../stores/useUserProfileStore.js');
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <GatewayStartup><p>完整应用</p></GatewayStartup>
    </QueryClientProvider>));
    await wait(() => !!doc.body.textContent?.includes('今日复习 1 / 10'));
    await click('学习设置');
    await wait(() => !!doc.querySelector('[role="dialog"]'));
    await click('日语');
    await wait(() => !!doc.querySelector('[aria-label="生词等级范围"]'));
    await click('保存学情配置');
    await wait(() => !!doc.body.textContent?.includes('学习设置已变化'));
    expect(users.getState().profile.targetLanguage).toBe('en');
    expect(writes[0]).toMatchObject({
      activeLanguage: 'en', expected: { displayName: '雪', targetLanguage: 'ja', dailyGoalCards: 8 },
      changes: { studyGoal: 'JLPT_N3', dailyGoalCards: 8 },
    });
    expect(JSON.stringify(writes[0])).not.toContain('totalCardsReviewed');
    expect(JSON.stringify(writes[0])).not.toContain('userId');
    await click('取消');
    await wait(() => !doc.querySelector('[role="dialog"]'));
    await click('学习设置');
    await wait(() => !!doc.querySelector('[role="dialog"]'));
    await click('日语');
    await wait(() => !!doc.querySelector('[aria-label="生词等级范围"]'));
    await click('保存学情配置');
    await wait(() => !doc.querySelector('[role="dialog"]') && !!doc.body.textContent?.includes('今日复习 6 / 8'));
    expect(users.getState().profile.targetLanguage).toBe('ja');
    expect(users.getState().dailyTask.cardsReviewedCount).toBe(6);
    await wait(() => client.isMutating() === 0 && client.isFetching() === 0 &&
      !!doc.body.textContent?.includes('这个语种还没有卡片'));
    await act(async () => { await Bun.sleep(10); });
    expect(writes).toHaveLength(2);
    // Store callers can also select a track implicitly by exam, without opening the form.
    await act(async () => {
      expect(await users.getState().updateProfile({ studyGoal: 'TOPIK_I' })).toBe(true);
    });
    expect(writes[2]).toMatchObject({
      activeLanguage: 'ja', expected: { targetLanguage: 'ko', dailyGoalCards: 10 },
      changes: { studyGoal: 'TOPIK_I' },
    });
    expect(users.getState().dailyTask.cardsReviewedCount).toBe(2);
    expect(requests).toEqual([]);
  } finally {
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 15000);
