import { expect, it, mock } from 'bun:test';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../toc/__tests__/dom-setup.js';

it('在阅读中引用原文，先预览再追加，关闭助教返回原位并保留作答', async () => {
  if (process.env['LEX_QUOTE_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEX_QUOTE_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  mock.module('../../utils/audio.js', () => ({ sound: { playClick() {} }, speechStudio: { stop() {} } }));
  const { useStudySessionStore: session } = await import('../../stores/useStudySessionStore.js');
  const { useUserProfileStore: users } = await import('../../stores/useUserProfileStore.js');
  const { QUERY_KEYS } = await import('../../queries/query-keys.js');
  const { ReadingComprehensionWorkbench } = await import('../ReadingComprehensionWorkbench.js');
  const { useTutorPanelFocus } = await import('../ai-tutor/useTutorPanelFocus.js');
  const { ReadingQuote } = await import('../agent-chat/ReadingQuote.js');
  const doc = dom.dom.window.document;
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (url) => { requests.push(String(url)); return Response.json([]); }) as typeof fetch;
  const user = users.getState().profile.userId;
  session.setState({ activeTab: 'READING' });
  client.setQueryData([...QUERY_KEYS.READING, user, 'ai', 'KO'], []);
  client.setQueryData([...QUERY_KEYS.READING, user, 'ai', 'EN'], [{
    id: 'sample', origin: 'ai', title: 'From the garden', body: 'The blue iris opened in April.',
    difficulty: 2, language: 'EN', questions: [{ prompt: 'Which flower?', correctAnswer: 'A',
      options: [{ key: 'A', text: 'Iris' }, { key: 'B', text: 'Rose' }] }],
  }]);
  function Workspace() {
    const open = session(s => s.isTutorOpen);
    const [input, setInput] = useState('原有草稿');
    const focus = useTutorPanelFocus(open, true, true);
    return <>
      <ReadingComprehensionWorkbench />
      <div ref={focus} tabIndex={-1} hidden={!open}>
        {open && <ReadingQuote setInput={setInput} />}
        <output>{input}</output>
        <button onClick={session.getState().closeTutor}>关闭导师</button>
      </div>
    </>;
  }
  const click = async (label: string) => act(async () => {
    const button = Array.from(doc.querySelectorAll('button')).find(b => b.textContent?.includes(label))!;
    button.focus();
    button.click();
  });
  try {
    await act(async () => dom.root.render(<QueryClientProvider client={client}><Workspace /></QueryClientProvider>));
    const passage = doc.querySelector<HTMLElement>('[data-manual-lookup]')!;
    const answer = doc.querySelector<HTMLButtonElement>('[aria-label="选择答案"] button')!;
    await click('Iris');
    const selected = answer.className;
    const text = Array.from(passage.querySelectorAll('p')).find(p => p.textContent?.startsWith('The blue'))!.firstChild!;
    const range = doc.createRange();
    range.setStart(text, 4);
    range.setEnd(text, 13);
    range.getBoundingClientRect = () => new dom.dom.window.DOMRect(50, 100, 44, 16);
    const select = async () => {
      doc.getSelection()!.removeAllRanges();
      doc.getSelection()!.addRange(range);
      await act(async () => text.dispatchEvent(new dom.dom.window.MouseEvent('mouseup', { bubbles: true })));
      await click('问助教');
    };
    const before = requests.length;
    await select();
    expect(session.getState().tutorSurface).toBe('free');
    expect(doc.querySelector('blockquote')?.textContent).toBe('blue iris');
    expect(doc.querySelector('output')?.textContent).toBe('原有草稿');
    await click('插入草稿');
    expect(doc.querySelector('output')?.textContent).toContain('原有草稿\n');
    expect(doc.querySelector('output')?.textContent).toContain('blue iris');
    await click('关闭导师');
    expect(doc.activeElement === passage).toBe(true);
    expect(doc.querySelector('[aria-label="选择答案"] button') === answer).toBe(true);
    expect(answer.className).toBe(selected);
    await select();
    await click('关闭导师');
    await act(async () => session.getState().openTutor(null));
    expect(doc.querySelectorAll('blockquote')).toHaveLength(0);
    expect(requests).toHaveLength(before);
    await select();
    expect(doc.querySelector('blockquote')?.textContent).toBe('blue iris');
    await act(async () => users.setState(s => ({ profile: { ...s.profile, targetLanguage: 'ko' } })));
    expect(doc.querySelectorAll('blockquote')).toHaveLength(0);
    expect(session.getState().readingQuote).toBeNull();
  } finally {
    await act(async () => dom.root.render(null));
    await client.cancelQueries();
    client.clear();
    globalThis.fetch = original;
    dom.teardown();
  }
}, 15000);
