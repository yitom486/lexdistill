import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('本地教材在不使用 Gateway 导入文本、EPUB、MOBI、文字 PDF、路径和网页，取消或拒收回执保留草稿且不刷新教材', async () => {
  if (!process.env['LEX_TEXT_FILE_CHILD']) {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_TEXT_FILE_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const online = onlineManager.isOnline();
  const fetch = globalThis.fetch;
  const userId = 'student_web_01';
  const ids: string[] = [];
  let books = 0;
  let http = 0;
  let reply = 'cancel';
  let kind: 'text' | 'epub' | 'mobi' | 'pdftext' = 'text';
  const invoke = async (cmd: string, args: { requestId?: string; filePath?: string; url?: string }) => {
    if (cmd === 'local_textbooks') { books++; return { userId, data: [] }; }
    if (reply.startsWith('manual') || reply.startsWith('web')) {
      const { requestId } = args;
      if (!requestId) throw new Error('Missing request id');
      ids.push(requestId);
      const web = reply.startsWith('web');
      expect(cmd).toBe(web ? 'local_import_web_article' : 'local_import_document_path');
      expect(args).toEqual(web ? { requestId, url: 'https://example.org/lesson?token=private' } : { requestId, filePath: '/tmp/Stories.azw' });
      if (reply === 'manualCancel') return null;
      const source = web ? 'url' : 'mobi';
      return { userId, data: { requestId, documentId: `doc_${source}_` + 'b'.repeat(64),
        taskId: `import_${source}_${requestId}`, lessons: 2, title: web ? 'Walks' : 'Stories', language: 'en',
        filename: web ? (reply === 'webWrong' ? '网页-example.org/path' : '网页-example.org')
          : (reply === 'manualWrong' ? 'Other.azw' : 'Stories.azw'),
      } };
    }
    if (cmd !== `local_import_${kind}_file`) throw new Error(cmd);
    const { requestId } = args;
    if (!requestId) throw new Error('Missing request id');
    expect(args).toEqual({ requestId });
    ids.push(requestId);
    if (reply === 'cancel') return null;
    if (reply === 'encoding') throw '请转换为 UTF-8 后重新选择。';
    const source = reply === 'wrongKind' ? (kind === 'epub' ? 'text' : 'epub') : kind;
    const filename = kind === 'pdftext' ? 'book.PdF' : kind === 'epub' ? 'book.ePuB' : kind === 'mobi' ? 'book.AzW' : 'file.MD';
    return { userId: reply === 'owner' ? 'other' : userId, data: {
      requestId: reply === 'stale' ? 'wrong' : requestId, documentId: `doc_${source}_` + 'a'.repeat(64),
      filename: reply === 'path' ? `/tmp/${filename}` : reply === 'format' ? 'file.bin' : filename,
      taskId: `import_${source}_602cb56c-f56f-4e97-b354-f4fe065ed904`, title: 'File', lessons: 2, language: 'en',
    } };
  };
  function button(label: string) {
    const node = [...doc.querySelectorAll('button')].find(el => el.textContent?.startsWith(label));
    if (!node) throw new Error('缺少按钮 ' + label);
    return node;
  }
  const click = (name: string) => act(async () => { button(name).click(); });
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 110 && !ready(); i++) await act(async () => { await Bun.sleep(15); });
    expect(ready(), doc.body.textContent ?? '').toBe(true);
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(async () => { http++; throw new Error('禁止网络'); }, { preconnect: fetch.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { default: LocalTextbooks } = await import('../../components/review/LocalTextbooks.js');
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <LocalTextbooks userId={userId} language="ja" />
    </QueryClientProvider>));
    await wait(() => books === 1);
    await click('粘贴课文');
    const draft = doc.querySelector('textarea[aria-label="课文正文"]') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, '未完成的草稿');
      draft.dispatchEvent(new dom.dom.window.Event('input', { bubbles: true }));
    });
    for (kind of ['text', 'epub', 'mobi', 'pdftext'] as const) {
      const initial = books;
      for (reply of ['cancel', 'owner', 'stale', 'path', 'format', 'encoding', 'wrongKind', 'ok', 'cancel']) {
        const before = ids.length;
        await click(kind === 'pdftext' ? '选择并导入文字 PDF' : kind === 'text' ? '选择并导入文本文件' : kind === 'epub' ? '选择并导入 EPUB' : '选择并导入 MOBI');
        await wait(() => ids.length > before && client.isMutating() === 0);
        await act(async () => { await Bun.sleep(25); });
        const text = doc.body.textContent ?? '';
        expect(draft.value).toBe('未完成的草稿');
        expect(text).not.toContain('/tmp/');
        if (reply === 'ok') {
          expect(text).toContain('已导入《File》，共 2 课');
          expect(text).toContain('英语教材');
        } else if (reply === 'cancel') {
          expect(text).not.toContain('已导入《File》');
          expect(doc.querySelector('[role="alert"]')).toBeNull();
        } else {
          expect(text).toContain(reply === 'encoding' ? 'UTF-8' : '导入回执');
          expect(books).toBe(initial);
        }
      }
      expect(books).toBe(initial + 1);
    }
    await click('使用文件路径或网址');
    const enter = async (label: string, value: string) => {
      const node = doc.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(node, value);
        node.dispatchEvent(new dom.dom.window.Event('input', { bubbles: true }));
      });
    };
    const submit = async (scenario: string) => {
      reply = scenario;
      const start = ids.length;
      await click('导入文档');
      await wait(() => ids.length > start && client.isMutating() === 0);
      await act(async () => { await Bun.sleep(25); });
      expect(draft.value).toBe('未完成的草稿');
    };
    await enter('电子书路径', '/tmp/Stories.azw');
    const initial = books;
    await submit('manualCancel');
    expect(books).toBe(initial);
    expect(doc.body.textContent).not.toContain('已导入《');
    await submit('manualWrong');
    expect(doc.body.textContent).toContain('导入回执');
    expect(books).toBe(initial);
    await submit('manual');
    expect(doc.body.textContent).toContain('已导入《Stories》');
    expect(books).toBe(initial + 1);
    await enter('网页文档网址', 'https://example.org/lesson?token=private');
    await submit('webWrong');
    expect(doc.body.textContent).toContain('导入回执');
    expect(books).toBe(initial + 1);
    await submit('web');
    expect(doc.body.textContent).toContain('已导入《Walks》');
    expect(doc.body.textContent).not.toContain('token=private');
    expect(books).toBe(initial + 2);
    expect(new Set(ids).size).toBe(41);
    expect(http).toBe(0);
  } finally {
    await act(async () => dom.root.render(null));
    onlineManager.setOnline(online);
    globalThis.fetch = fetch;
    client.clear();
    dom.teardown();
  }
}, 20000);
