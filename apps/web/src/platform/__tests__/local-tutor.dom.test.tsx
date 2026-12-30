import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('导师重挂只读当前回合，跨语种隔离并按回合停止', async () => {
  if (process.env['LEX_LOCAL_TUTOR_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_LOCAL_TUTOR_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const id = 'c0b27466-a602-4b99-b33a-ff52807588a2';
  const writes: unknown[] = [];
  const ticket = '1f892f94-dee3-43a6-ae4d-b8eb577fb4af';
  let answered = false;
  let savedId: string | null = null;
  let stopped = false;
  let sent = false;
  let reset = false;
  let wrongLanguage = false;
  const invoke = async (name: string, args: { language?: 'ja'|'en'|'ko'; request?: { action:string; turnId?:string } }) => {
    const language = args.language ?? 'en';
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name !== 'local_tutor') return false;
    const request = args.request!;
    if (request.action !== 'read') writes.push(request);
    if (request.action === 'stop' && request.turnId === id) stopped = true;
    if (request.action === 'send') sent = true;
    if (request.action === 'answer') answered = true;
    if (request.action === 'openSaved') savedId = ticket;
    if (request.action === 'closeSaved') savedId = null;
    if (request.action === 'reset') reset = true;
    const turns = language === 'en' && !reset ? [{ id, question: '测试问题', answer: '英文回答', cancelled: stopped }] : [];
    if (sent && !reset) turns.push({ id:'26a52692-0158-44f4-96de-ff7372205945', question:'为什么', answer:'新回复', cancelled:false });
    const approval = sent && !answered ? { id:ticket, turnId:turns.at(-1)!.id, tool:'dueCards' } : undefined;
    if (savedId) turns.push({ id, question:'旧问题', answer:'历史回答', cancelled:false });
    return { userId:'student_web_01', language:wrongLanguage ? 'ko' : language, savedId, turns, learning:!savedId && !!turns.length, approval,
      phase:turns.length && (!stopped || approval) ? 'running' : 'ready', error:null };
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
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } } });
    const { LocalReview } = await import('../../components/review/LocalReview.js');
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <LocalReview />
    </QueryClientProvider>));
    await wait('这个语种还没有卡片');
    await click('AI 导师');
    await wait('英文回答');
    await click('收起导师');
    await click('日语');
    await wait('JLPT N3');
    await click('AI 导师');
    await wait('临时对话');
    await wait('开启学情查询');
    expect(doc.body.textContent).not.toContain('英文回答');
    await click('英语');
    await wait('大学英语六级');
    await click('AI 导师');
    await wait('英文回答');
    expect(writes).toEqual([]);
    const stop = doc.querySelector<HTMLButtonElement>('button[aria-label*="停止"]');
    expect(stop).toBeTruthy();
    await act(async () => stop!.click());
    await wait('已停止');
    expect(writes).toEqual([{ action:'stop', turnId:id }]);
    const win = dom.dom.window;
    const input = doc.querySelector('textarea[aria-label="向导师发消息"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '为什么');
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
    });
    await click('本地教材');
    expect(doc.querySelector('textarea[aria-label="向导师发消息"]')).toBe(input);
    await click('本地复习');
    await click('收起导师');
    expect(doc.querySelector('textarea[aria-label="向导师发消息"]')).toBeNull();
    await click('AI 导师');
    await wait('英文回答');
    const reopened = doc.querySelector<HTMLTextAreaElement>('textarea[aria-label="向导师发消息"]')!;
    expect(reopened.value).toBe('为什么');
    expect(writes).toHaveLength(1);
    await act(async () => { reopened.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await wait('新回复');
    expect(writes[1]).toMatchObject({ action:'send', text:'为什么', previous:id, runtimeId:'codex-native', learning:true });
    await wait('到期卡片数');
    await click('收起导师');
    await click('AI 导师');
    await wait('仅允许这一次');
    expect(writes).toHaveLength(2);
    await click('拒绝');
    await wait('新回复');
    expect(writes[2]).toEqual({ action:'answer', turnId:'26a52692-0158-44f4-96de-ff7372205945', ticket, allow:false });
    for(let i=0; i<50 && doc.body.textContent?.includes('仅允许这一次'); i++) await act(async()=>{await Bun.sleep(10);});
    expect(doc.body.textContent).not.toContain('仅允许这一次');
    await click('新建对话');
    expect(writes[3]).toEqual({ action:'reset', turnId:'26a52692-0158-44f4-96de-ff7372205945' });
    await wait('打开长期对话');
    await click('打开长期对话');
    await wait('历史回答');
    expect(doc.body.textContent).not.toContain('开启学情查询');
    await click('收起导师');
    await click('AI 导师');
    await wait('历史回答');
    expect(writes).toHaveLength(5);
    await click('清除本地记录');
    await click('取消');
    await click('关闭长期对话');
    expect(writes[5]).toEqual({ action:'closeSaved', savedId:ticket, previous:id, forget:false });
    await wait('打开长期对话');
    await click('收起导师');
    wrongLanguage = true;
    await click('AI 导师');
    await wait('无法核对导师回执');
    expect(writes).toHaveLength(6);
  } finally {
    await act(async () => dom.root.render(null));
    dom.teardown();
    client.clear();
  }
}, 15000);
