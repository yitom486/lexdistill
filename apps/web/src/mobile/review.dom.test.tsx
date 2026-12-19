import { expect, test } from 'bun:test';
import React from 'react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../components/toc/__tests__/dom-setup.js';

test('断网时手机复习等写入确认才切卡，失败可重试', async () => {
  const dom = await setupDom(true);
  const { mockIPC, clearMocks } = await import('@tauri-apps/api/mocks');
  const { Review } = await import('./Review.js');
  const client = new QueryClient();
  const online = onlineManager.isOnline();
  onlineManager.setOnline(false);
  const cards = [{ id: 'one', front: '明日', back: '明天', language: 'ja', revision: 0, dueAtMs: null }];
  const reviews: unknown[] = [];
  let reads = 0;
  let rejectWrite = true;
  mockIPC((cmd, args) => {
    if (cmd === 'open_deck') {
      reads++;
      return { cards };
    }
    if (cmd === 'preview_card') {
      expect(args).toEqual({ cardId: 'one', revision: 0 });
      return { AGAIN: 60000, HARD: 360000, GOOD: 660000, EASY: 86400000 };
    }
    if (cmd === 'rate_card' && args && 'review' in args) {
      if (rejectWrite) throw new Error('read-only');
      reviews.push(args.review);
      return { ...cards[0], revision: 1, dueAtMs: Date.now() + 660000 };
    }
    if (cmd === 'add_card' && args && 'card' in args) {
      expect(args.card).toMatchObject({ front: 'cat', back: '猫' });
      return { ...args.card as object, revision: 0, dueAtMs: null };
    }
    throw new Error('unexpected command ' + cmd);
  });
  const waitFor = async (text: string) => {
    for (let i = 0; i < 30 && !dom.container.textContent?.includes(text); i++) {
      await act(async () => { await Bun.sleep(5); });
    }
    expect(dom.container.textContent).toContain(text);
  };
  const click = async (text: string) => {
    await waitFor(text);
    const button = [...dom.container.querySelectorAll('button')].find(b => b.textContent?.includes(text));
    if (!button) throw new Error('missing button ' + text);
    await act(async () => button.click());
  };
  try {
    await act(async () => dom.root.render(<QueryClientProvider client={client}><Review /></QueryClientProvider>));
    await waitFor('明日');
    expect(dom.container.textContent).not.toContain('明天');
    await click('查看答案');
    await waitFor('明天');
    await waitFor('11 分钟');
    await click('良好');
    await waitFor('保存结果尚未确认');
    expect(reviews).toHaveLength(0);
    rejectWrite = false;
    await click('重新读取');
    await click('查看答案');
    const readsBefore = reads;
    await waitFor('11 分钟');
    await click('良好');
    await waitFor('当前卡片已完成');
    expect(reads).toBe(readsBefore);
    expect(reviews).toEqual([expect.objectContaining({ revision: 1, rating: 'GOOD', cardId: 'one' })]);
    expect(reads).toBeGreaterThanOrEqual(2);
    await click('添加卡片');
    await waitFor('保存到本机');
    expect(dom.container.querySelector('form button[type=submit],form button:not([type])')?.hasAttribute('disabled')).toBe(true);
    for (const [selector, value] of [['input', 'cat'], ['textarea', '猫']] as const) {
      const field = dom.container.querySelector(selector);
      if (!field) throw new Error('missing field');
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
      await act(async () => {
        setter?.call(field, value);
        field.dispatchEvent(new dom.dom.window.Event('input', { bubbles: true }));
      });
    }
    await click('保存到本机');
    await waitFor('已保存到本机');
    expect(dom.container.textContent).toContain('cat');
  } finally {
    clearMocks();
    dom.teardown();
    client.clear();
    onlineManager.setOnline(online);
  }
});
