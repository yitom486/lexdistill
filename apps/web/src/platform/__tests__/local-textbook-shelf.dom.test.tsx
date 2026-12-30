import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import type { TextbookRead } from '../textbook-request.js';

it('同一旧版 AST 的两份教材按文档切换，延迟的正文不会覆盖当前阅读或听力', async () => {
  if (process.env['LEX_SHELF_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_SHELF_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const userId = 'student_web_01';
  let countReads = 0;
  const opened: string[] = [], positions: string[] = [], unexpected: string[] = [];
  const entries = ['A', 'B', 'C'].map(documentId => ({
    documentId, id: 'identical', kind: 'legacy', language: documentId === 'C' ? 'JA' : 'EN',
    title: 'Book ' + documentId, shortTitle: 'Edition ' + documentId, owned: true,
    revision: '1', publisher: null, level: 'A1', matches: documentId === 'A' ? [] : ['two'],
    nodes: ['one', 'two'].map(id => ({ id, title: documentId + '-' + id, kind: 'lesson', parentId: null })),
  }));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const invoke = async (cmd: string, args: { request?: TextbookRead }) => {
    if (cmd === 'local_vocabulary') return { userId, language: 'en', scope: {}, entries: [] };
    const req = args.request;
    if (cmd === 'local_textbooks' && req) {
      if (req.kind === 'shelf') return { userId, data: entries };
      if (req.kind === 'lessonStats') return {userId,data:{documentId:req.documentId,owned:true,items:[]}};
      if (req.kind === 'readLesson') {
        opened.push(req.documentId + '/' + req.nodeId);
        if (opened.length === 1) await gate;
        if (req.documentId === 'B' && req.nodeId === 'one') throw new Error('本课暂时无法读取');
        const entry = entries.find(e => e.documentId === req.documentId)!;
        const { id, language, level, title, shortTitle, nodes } = entry;
        return { userId, data: { nodeId:req.nodeId, counts:null, document: { id: req.documentId, kind: 'legacy', owned: true, ast: {
          id, language, level, title, shortTitle, lessons: nodes.map((node, i) => ({
            ...node, lessonNumber: i + 1, vocabularies: [], grammarPoints: [],
            dialogues: entry.matches.includes(node.id) ? [{ speaker: 'S', japanese: 'Voice ' + title, chinese: '译文' }] : [],
          })).filter(node => node.id === req.nodeId),
        } } } };
      }
      if (!('documentId' in req)) throw new Error(req.kind);
      const { documentId } = req;
      if (req.kind === 'position') {
        positions.push(documentId);
        return { userId, data: { documentId, locator: { lessonId: documentId === 'B' ? 'two' : 'one' }, revision: 'saved' } };
      }
      if (req.kind === 'annotationCount') {
        countReads++;
        if (countReads === 1) return { userId, data: { documentId: 'A', count: 88 } };
        if (countReads === 2) return { userId, data: { documentId, count: 1.5 } };
        return { userId, data: { documentId, count: documentId === 'B' ? 65 : 3 } };
      }
      if (req.kind === 'slots') return { userId, data: { documentId, slots: [] } };
    }
    unexpected.push(cmd + '/' + req?.kind);
    throw new Error(cmd);
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 150 && !test(); i++) await act(async () => { await Bun.sleep(10); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const render = (child: React.ReactNode) => act(async () => dom.root.render(
    <QueryClientProvider client={client}>{child}</QueryClientProvider>));
  const tab = (name: string) => [...doc.querySelectorAll<HTMLElement>('[role="tab"]')].find(el => el.textContent === name);
  const current = () => {
    const selected = doc.querySelector('button[aria-current="true"]')?.textContent;
    const heading = doc.querySelector('[data-lookup-scope] h3')?.textContent;
    return heading && selected?.includes(heading) ? heading : undefined;
  };
  const original = globalThis.fetch;
  try {
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0]) => {
      unexpected.push(String(url));
      throw new Error('桌面档案的教材读取应走本机');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { TextbookCurriculum } = await import('../../components/TextbookCurriculum.js');
    await render(<TextbookCurriculum onStartLessonQuiz={() => {}} onAddCardFromTextbook={async () => {}} />);
    await wait(() => opened.length === 1 && !!tab('Edition B'));
    expect(opened).toEqual(['A/one']);
    expect(tab('Edition C')).toBeUndefined();
    await act(async () => tab('Edition B')!.click());
    await wait(() => !!current()?.includes('B-two'));
    await act(async () => { release(); await Bun.sleep(20); });
    expect(current()).toContain('B-two');
    const retryCount = () => [...doc.querySelectorAll('button')].find(b => b.textContent === '重新读取批注数量');
    for (const attempt of [1, 2]) {
      await wait(() => countReads === attempt && !!retryCount());
      expect(doc.body.textContent).not.toContain('条重点批注');
      await act(async () => retryCount()!.click());
    }
    await wait(() => !!doc.body.textContent?.includes('65 条重点批注'));
    expect(positions).toEqual(['A','B']);
    expect(opened).toEqual(['A/one','B/two']);
    const choose = (label: string) => act(async () => {
      const button = [...doc.querySelectorAll('button')].find(b => b.textContent?.includes(label));
      expect(button).toBeDefined();
      button!.click();
    });
    await choose('B-one');
    await wait(() => !!doc.body.textContent?.includes('重新读取正文'));
    expect(doc.querySelector('[data-lookup-scope] h3')).toBeNull();
    expect(unexpected).toEqual([]);
    await choose('B-two');
    await wait(() => current() === 'B-two');
    expect(opened).toEqual(['A/one','B/two','B/one','B/two']);
    await act(async () => tab('Edition A')!.click());
    await wait(() => !!current()?.includes('A-one'));
    await wait(() => !!doc.body.textContent?.includes('3 条重点批注'));
    expect(doc.body.textContent).not.toContain('65 条重点批注');
    await act(async () => tab('Edition B')!.click());
    await wait(() => !!current()?.includes('B-two'));
    await render(null);
    await wait(() => !client.getQueryCache().getAll().some(q => q.queryKey[3] === 'lesson'));
    opened.length = 0;
    const { TextbookListening } = await import('../../components/listening/TextbookListening.js');
    await render(<TextbookListening language="en" />);
    await wait(() => !!doc.querySelector('button[title="下一句"]'));
    expect(opened).toEqual(['B/two']);
    await render(<TextbookListening language="ja" />);
    await wait(() => !!doc.querySelector('button[title="下一句"]') && opened.length === 2);
    expect(opened).toEqual(['B/two', 'C/two']);
    expect(unexpected).toEqual([]);
  } finally {
    release();
    await render(null);
    globalThis.fetch = original;
    client.clear();
    dom.teardown();
  }
}, 60000);
