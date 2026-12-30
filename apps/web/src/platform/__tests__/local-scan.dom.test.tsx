import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('扫描识别只在主动操作时开始和保存，拒绝跨语种、错页和伪造回执', async () => {
  if (process.env['LEX_SCAN_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_SCAN_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient();
  const userId = 'student_web_01';
  const id = crypto.randomUUID();
  const base = { id, first: 1, last: 1, filename: 'market.pdf' };
  const writes: unknown[] = [];
  let language = 'en';
  let job: unknown = null;
  const invoke = async (name: string, args: { request: { action: string } }) => {
    expect(name).toBe('local_pdf_scan');
    const { request } = args;
    if (request.action !== 'read') writes.push(request);
    if (request.action === 'start') job = { ...base, phase: 'running' };
    if (request.action === 'stop') job = null;
    if (request.action === 'save') job = { ...base, phase: 'saved', receipt: { userId, data: {
      filename: base.filename, requestId: id, title: 'Market', lessons: 1, language,
      taskId: 'import_pdfscan_' + id, documentId: 'doc_pdfscan_' + 'a'.repeat(64),
    } } };
    return { userId, language, job };
  };
  const wait = async (text: string) => {
    for (let i = 0; i < 120 && !doc.body.textContent?.includes(text); i++) await act(async () => { await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  const click = async (text: string) => {
    const button = Array.from(doc.querySelectorAll('button')).find(b => b.textContent?.startsWith(text));
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } } });
    const { LocalPdfScan } = await import('../../components/review/LocalPdfScan.js');
    const { scanRequest } = await import('../../queries/local-scan.js');
    const open = async () => {
      await act(async () => dom.root.render(<QueryClientProvider client={client}><LocalPdfScan language="en" /></QueryClientProvider>));
      await click('扫描与图文识别');
    };
    await open();
    await wait('选择扫描 PDF');
    await click('选择扫描 PDF');
    await wait('停止识别');
    await act(async () => dom.root.render(null));
    await open();
    await wait('停止识别');
    expect(writes).toEqual([expect.objectContaining({ action: 'start', first: 1, last: 1, runtimeId: 'codex-native' })]);
    await click('停止识别');
    await wait('选择扫描 PDF');
    expect(writes[1]).toEqual({ action: 'stop', id });
    await act(async () => dom.root.render(null));
    job = { ...base, phase: 'review', pages: ['Seven lemons'] };
    await open();
    await wait('确认保存教材');
    const field = doc.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Seven lemons.');
      field.dispatchEvent(new dom.dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => dom.root.render(null));
    await open();
    await wait('确认保存教材');
    expect(doc.querySelector('textarea')?.value).toBe('Seven lemons.');
    expect(writes.length).toBe(2);
    await click('确认保存教材');
    await wait('已保存至英语教材');
    expect(writes[2]).toEqual({ action: 'save', id, pages: ['Seven lemons.'] });
    await act(async () => dom.root.render(null));
    language = 'ko';
    await expect(scanRequest('en', { action: 'read' })).rejects.toThrow('无法核对');
    language = 'en';
    for (job of [{ ...base, phase: 'review', last: 2, pages: ['only one'] }, { ...base, phase: 'saved' }]) {
      await expect(scanRequest('en', { action: 'read' })).rejects.toThrow('无法核对');
    }
  } finally {
    await act(async () => dom.root.render(null));
    dom.teardown();
    client.clear();
  }
}, 15000);
