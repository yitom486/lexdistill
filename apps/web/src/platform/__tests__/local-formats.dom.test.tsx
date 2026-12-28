import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('模板工作台可离线保存、恢复和预览，拒绝损坏回执和跨模板结果', async () => {
  if (process.env['LEX_FORMATS_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_FORMATS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const builtin = {
    id: 'study-basic', name: '基础模板', entryType: 'term', fields: { Expression: '{expression}' },
    frontTemplate: '{{Expression}}', backTemplate: '{{FrontSide}}', css: '', templateVersion: 4, userModified: false,
  };
  let stored = builtin;
  let broken = 'list';
  const http: string[] = [];
  const writes: unknown[] = [];
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture('en');
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_card_formats') return broken === 'list' ? [builtin, builtin] : [stored];
    if (name === 'local_preview_card') {
      const { inlineFormat } = args['request'] as {inlineFormat: typeof builtin};
      return {
        format: { ...inlineFormat, id: broken === 'preview' ? 'other' : inlineFormat.id, templateVersion: 0, userModified: true },
        rendered: { fields: { Expression: '食べる' }, frontHtml: '食べる', backHtml: 'example' }, issues: [],
      };
    }
    if (name === 'local_save_card_format') {
      writes.push(args);
      const edit = args['format'] as typeof builtin;
      const updated = { ...edit, templateVersion: 5, userModified: true };
      if (broken === 'save') return { ...updated, id: 'other' };
      stored = updated;
      return stored;
    }
    if (name === 'local_reset_card_format') {
      writes.push(args);
      if (broken === 'reset') return { ...builtin, userModified: true };
      stored = builtin;
      return stored;
    }
    return false;
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 140 && !test(); i++) await act(async () => { await Bun.sleep(12); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (text: string) => wait(() => !!doc.body.textContent?.includes(text));
  const click = async (text: string) => {
    const b = [...doc.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
    expect(b, text).toBeDefined();
    await act(async () => b!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async url => {
      http.push(String(url));
      return Response.json({ formats: [builtin] });
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await see('这个语种还没有卡片');
    await click('卡片模板');
    await see('模板列表读取失败');
    broken = 'preview';
    await click('重新读取');
    await see('基础模板');
    const frame = () => doc.querySelector<HTMLIFrameElement>('iframe[title="卡片预览"]');
    await see('预览回执');
    expect(frame()).toBeNull();
    broken = 'save';
    expect(writes).toHaveLength(0);
    const input = doc.querySelector<HTMLInputElement>('input[aria-label="模板名称"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, '新模板');
      input.dispatchEvent(new dom.dom.window.Event('input', { bubbles: true }));
    });
    await wait(() => !!frame()?.srcdoc.includes('食べる'));
    expect(frame()?.getAttribute('sandbox')).toBe('');
    await click('保存模板');
    await see('保存回执');
    expect(stored).toEqual(builtin);
    broken = 'reset';
    await click('保存模板');
    await see('模板已保存');
    expect(stored).toMatchObject({ name: '新模板', templateVersion: 5, userModified: true });
    await click('恢复内置');
    await see('恢复回执');
    expect(input.value).toBe('新模板');
    broken = '';
    await click('恢复内置');
    await see('已恢复内置模板');
    expect(writes.at(-1)).toEqual({formatId:'study-basic',expectedVersion:5});
    expect(input.value).toBe('基础模板');
    expect(http).toEqual([]);
    await render(null);
    onlineManager.setOnline(true);
    Reflect.deleteProperty(dom.dom.window, '__TAURI__');
    const { useCardFormatsQuery } = await import('../../queries/anki-queries.js');
    function Browser() {
      const formats = useCardFormatsQuery();
      return <div>{formats.data?.formats[0]?.name}</div>;
    }
    await render(<Browser />);
    await see('基础模板');
    expect(http.some(path => path.endsWith('/api/flashcards/formats'))).toBe(true);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
