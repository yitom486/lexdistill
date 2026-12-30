import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('本机 APKG 操作核对文件、语种和保存结果，导入后刷新复习队列', async () => {
  if (process.env['LEX_APKG_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_APKG_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const endpoint = '/tmp/legacy.apkg';
  const digest = 'a'.repeat(64);
  let exported = 0;
  let reads = 0;
  const imports: Record<string, unknown>[] = [];
  let rejectImport: ((error: Error) => void) | undefined;
  const cancellations: unknown[] = [];
  const http: string[] = [];
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture('ko');
    if (name === 'local_review_page') {
      reads++;
      return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    }
    if (name === 'local_anki_status') return { enabled: false, endpoint: 'http://127.0.0.1:8765', connected: false, ankiVersion: null };
    if (name === 'platform_pick_file') return endpoint;
    if (name === 'local_analyze_apkg') return { digest, fileLabel: 'legacy.apkg', noteCount: 2, cardCount: 2, decks: [{ name: 'A', noteCount: 1 }, { name: 'B', noteCount: 1 }],
      models: [], mediaFileCount: 0, mediaRefCount: 0, truncated: false };
    if (name === 'local_cancel_apkg_import') {
      cancellations.push(args);
      return true;
    }
    if (name === 'local_import_apkg') {
      imports.push(args);
      if (imports.length === 3) return new Promise((_, reject) => { rejectImport = reject; });
      return { userId: 'student_web_01', language: 'ko', digest: imports.length === 1 ? 'b'.repeat(64) : digest, created: 1,
        skippedEmpty: 0, skippedDuplicate: 0, mediaStored: 0, mediaSkipped: 0, decks: ['A'], truncated: false };
    }
    if (name === 'local_export_apkg') {
      expect(args).toEqual({ request: { language: 'ko' } });
      return ++exported === 1 ? null : { filename: 'out.apkg', userId: 'student_web_01', language: 'ko', formatId: 'study-basic', noteCount: 1, truncated: false };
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
      return Response.json({ enabled: false, connected: false, endpoint, ankiVersion: null });
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { LocalReview } = await import('../../components/review/LocalReview.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<LocalReview />);
    await see('这个语种还没有卡片');
    await click('Anki 设置');
    await see('导出 APKG');
    await click('导出 APKG');
    await see('已取消导出');
    expect(doc.body.textContent).not.toContain('已导出');
    await click('导出 APKG');
    await see('已导出 1 张至 out.apkg');
    await click('导入 APKG');
    await click('选择文件');
    await wait(() => doc.querySelector<HTMLInputElement>('input[aria-label="APKG 文件"]')?.value === endpoint);
    await click('分析');
    await see('2 条笔记');
    const boxes = doc.querySelectorAll<HTMLElement>('[role="dialog"] input[type="checkbox"]');
    await act(async () => boxes[1]!.click());
    await click('导入选中牌组到生词本（ko）');
    await see('导入回执');
    expect(imports[0]).toEqual({ requestId: expect.any(String), request: { filePath: endpoint, language: 'ko', deckNames: ['A'], digest } });
    const before = reads;
    await click('导入选中牌组到生词本（ko）');
    await see('新建 1');
    expect(reads).toBeGreaterThan(before);
    await click('导入选中牌组到生词本（ko）');
    await see('取消导入');
    await click('取消导入');
    await see('正在取消…');
    expect(cancellations).toEqual([{ requestId: imports[2]!.requestId }]);
    expect(imports[2]!.requestId).not.toBe(imports[1]!.requestId);
    await click('导入选中牌组到生词本（ko）');
    expect(imports).toHaveLength(3);
    await act(async () => rejectImport!(new Error('已取消导入。')));
    await see('已取消导入。');
    await click('导入选中牌组到生词本（ko）');
    await see('新建 1');
    expect(imports).toHaveLength(4);
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
