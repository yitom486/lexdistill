import React from 'react';
import type { TextbookInspectionDocSummary, TextbookInspectionResult } from '@lexdistill/protocol';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('离线核对 PDF，拒绝过期回执与错误数量，取消后丢弃旧结果', async () => {
  if (process.env['LEX_INSPECTION_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_INSPECTION_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? out + err : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  const vars = { filename: '教材.pdf', filePath: '/books/教材.pdf' };
  const http: string[] = [];
  const unmatched: TextbookInspectionResult = { status: 'not_imported', canDirectlyUse: false, summary: '尚未导入' };
  const lesson: TextbookInspectionDocSummary['lessonDetails'][number] = { lessonId: 'one', title: '第1课', status: 'ready', hasPassage: true, lineCount: 2,
    vocabCount: 1, grammarCount: 0, exerciseCount: 3, hasPreview: false, hasSummary: false };
  const book: TextbookInspectionDocSummary = { documentId: 'book', title: '河边', displayTitle: '河边', sourceKind: 'user_import', updatedAt: 'now',
    matchKind: 'file', outlineConfirmed: true, lessonCount: 1, readyLessonCount: 1, passageLessonCount: 1,
    lineCount: 2, vocabCount: 1, grammarCount: 0, exerciseCount: 3, hasShreddedAssets: true, lessonDetails: [lesson] };
  const report: TextbookInspectionResult & { matchedDocument: TextbookInspectionDocSummary } = { status: 'ready', canDirectlyUse: true, summary: '已导入《河边》：1/1 个部分就绪，1 个部分有正文、1 个生词、0 项语法、3 道习题。', matchedDocument: book };
  let corrupt = '';
  let cancelled = '';
  let active = '';
  let release: (() => void) | undefined;
  const invoke = async (name: string, args: { filePath?: string; requestId: string; request?: { kind: string } }) => {
    if (name === 'platform_pick_file') return vars.filePath;
    if (name === 'local_textbooks' && args.request?.kind === 'shelfTitles') return { userId, data: [] };
    if (name === 'local_cancel_textbook_inspection') { cancelled = args.requestId; return; }
    expect(name).toBe('local_inspect_textbook');
    expect(args.filePath).toBe(vars.filePath);
    active = args.requestId;
    if (corrupt === 'slow') await new Promise<void>(resolve => { release = resolve; });
    if (corrupt === 'failure') throw new Error('本地文件已移动');
    const data = structuredClone(report);
    if (corrupt === 'lines') data.matchedDocument.lineCount++;
    if (corrupt === 'ready') data.matchedDocument.lessonDetails[0]!.status = 'pending';
    if (corrupt === 'assets') data.canDirectlyUse = false;
    if (corrupt === 'duplicate') data.matchedDocument.lessonDetails.push(lesson);
    if (corrupt === 'status') data.status = 'not_imported';
    return { userId: corrupt === 'owner' ? 'foreign' : userId,
      requestId: corrupt === 'stale' ? 'stale' : args.requestId, data: corrupt === 'missing' ? { ...report, matchedDocument: undefined } : data };
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 120 && !test(); i++) await act(async () => { await Bun.sleep(12); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (s: string) => wait(() => !!doc.body.textContent?.includes(s));
  const click = async (s: string) => {
    const button = [...doc.querySelectorAll('button')].find(b => b.textContent?.trim() === s);
    expect(button, s).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    onlineManager.setOnline(false);
    Object.assign(dom.dom.window, { __TAURI__: { core: { invoke } } });
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0]) => {
      const path = new URL(String(url), 'http://localhost').pathname;
      http.push(path);
      if (path.includes('/another/')) return Response.json(unmatched);
      throw new Error('unexpected HTTP');
    }, { preconnect: original.preconnect });
    const { requestInspectTextbookImport: inspect } = await import('../../queries/textbook-pipeline.js');
    expect(await inspect(vars)).toEqual(report);
    for (corrupt of ['owner', 'stale', 'lines', 'ready', 'assets', 'duplicate', 'status', 'missing']) {
      await expect(inspect(vars)).rejects.toThrow();
    }
    corrupt = 'slow';
    const controller = new AbortController();
    const reading = inspect(vars, controller.signal);
    await wait(() => !!release);
    controller.abort();
    release!();
    await expect(reading).rejects.toThrow();
    expect(cancelled).toBe(active);
    corrupt = '';
    const { default: LocalTextbooks } = await import('../../components/review/LocalTextbooks.js');
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <LocalTextbooks userId={userId} language="ja" />
    </QueryClientProvider>));
    await click('检查本地 PDF');
    await see('已导入《河边》：1/1 个部分就绪');
    await see('正文 1 个部分 / 2 行');
    expect(doc.body.textContent?.match(/已导入《河边》/g)).toHaveLength(1);
    expect(doc.body.textContent).not.toContain('继续检查目录');
    corrupt = 'failure';
    await click('重新检测');
    await see('本地文件已移动');
    expect(doc.body.textContent).not.toContain('已导入《河边》：1/1 个部分就绪');
    expect(doc.body.textContent).not.toContain('河边');
    corrupt = '';
    await click('重新检测');
    await see('已导入《河边》：1/1 个部分就绪');
    await click('关闭检测');
    expect(doc.body.textContent).not.toContain('已导入《河边》：1/1 个部分就绪');
    expect(http).toEqual([]);
    expect(await inspect({ ...vars, userId: 'another' })).toEqual(unmatched);
    expect(http).toEqual(['/api/documents/another/inspect-import']);
  } finally {
    release?.();
    await act(async () => dom.root.render(null));
    client.clear();
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
  }
}, 20000);
