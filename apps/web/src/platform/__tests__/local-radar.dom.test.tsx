import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线技能画像按当前预览语种读取，区分失败、未测与真实零分', async () => {
  if (process.env['LEX_RADAR_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_RADAR_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const calls: string[] = [];
  const requests: unknown[] = [];
  const unseen = { id: 'jp.new', name: '未测语法', dimension: 'GRAMMAR', proficiency: 0,
    totalAttempts: 0, correctAttempts: 0, consecutiveErrors: 0, status: 'NORMAL' };
  const reading = { ...unseen, id: 'jp.read', dimension: 'READING', name: '段落主旨', totalAttempts: 1, consecutiveErrors: 1 };
  const invalidReports = [
    { userId: 'foreign' },
    { userId: undefined },
    { targetLanguage: undefined },
    { targetLanguage: 'ko' },
    { evidence: undefined },
    { evidence: { attempts: 1, correct: 0, accuracy: null, observedSkillCount: 1 } },
    { allMetrics: [reading, { ...unseen, id: 'en.other' }] },
    { allMetrics: [reading, { ...unseen, status: 'STRENGTH' }] },
  ] as const;
  let override: object = invalidReports[0];
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko' | null } = {}) => {
    const lang = args.language ?? 'en';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(lang);
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_skill_radar') {
      requests.push(args);
      return { userId: 'student_web_01', targetLanguage: lang,
        allMetrics: lang === 'ja' ? [reading, unseen] : [],
        evidence: lang === 'ja' ? { attempts: 1, correct: 0, accuracy: 0, observedSkillCount: 1 }
          : { attempts: 0, correct: 0, accuracy: null, observedSkillCount: 0 }, ...override };
    }
    return false;
  };
  const wait = async (text: string) => {
    for (let i = 0; i < 120 && !doc.body.textContent?.includes(text); i++) await act(async () => { await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  const click = async (text: string, selector = 'button') => {
    const button = Array.from(doc.querySelectorAll<HTMLButtonElement>(selector)).find(b => b.textContent?.startsWith(text));
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async url => { calls.push(String(url)); return Response.error(); }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } } });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <GatewayStartup><p>完整应用</p></GatewayStartup>
    </QueryClientProvider>));
    await wait('这个语种还没有卡片');
    await click('日语');
    await wait('JLPT N3');
    await click('技能画像');
    await wait('技能画像读取失败');
    expect(doc.body.textContent).not.toContain('段落主旨');
    expect(doc.body.textContent).not.toContain('待评测');
    const skills = { queryKey: ['learner', 'profile', 'student_web_01', 'ja', 'skills'] };
    for (const invalid of invalidReports.slice(1)) {
      override = invalid;
      await act(async () => client.resetQueries(skills));
      expect({ invalid, status: client.getQueryState(skills.queryKey)?.status }).toEqual({ invalid, status: 'error' });
      await wait('技能画像读取失败');
      expect(doc.body.textContent).not.toContain('段落主旨');
    }
    override = {};
    await click('重试');
    await wait('段落主旨');
    expect(doc.body.textContent).toContain('0%');
    expect(doc.body.textContent).toContain('待练习');
    expect(doc.body.textContent).not.toContain('去做题');
    await click('阅读', '[role=tab]');
    expect(doc.body.textContent).toContain('段落主旨');
    expect(doc.body.textContent).not.toContain('未测语法');
    override = { evidence: undefined };
    await act(async () => client.invalidateQueries(skills));
    await wait('画像可能不是最新');
    expect(doc.body.textContent).toContain('段落主旨');
    override = {};
    await click('韩语');
    await wait('TOPIK');
    await click('技能画像');
    await wait('待评测');
    expect(doc.body.textContent).not.toContain('段落主旨');
    expect(requests).toEqual([
      ...Array(invalidReports.length + 2).fill({ language: 'ja' }), { language: 'ko' },
    ]);
    expect(calls).toEqual([]);
  } finally {
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    await act(async () => dom.root.render(null));
    dom.teardown();
    client.clear();
  }
}, 15000);
