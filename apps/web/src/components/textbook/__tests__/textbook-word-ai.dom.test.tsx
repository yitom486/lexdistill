import { afterEach, expect, it } from 'bun:test';
import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { gatewayClient, type StreamTurnOptions } from '../../../lib/gateway-client.js';
import { WordAiPanel } from '../../WordAiPanel.js';
import { TextbookWordAiPanel } from '../TextbookWordAiPanel.js';
import { StructuredVocabularyList } from '../StructuredVocabularyList.js';
import { act, setupDom, type DomHandle } from '../../toc/__tests__/dom-setup.js';
import { useGatewayStore } from '../../../stores/useGatewayStore.js';

let dom: DomHandle | undefined;
let client: QueryClient | undefined;
const originalFetch = globalThis.fetch;
afterEach(() => {
  dom?.teardown(); dom = undefined; client?.clear(); client = undefined;
  globalThis.fetch = originalFetch;
  useGatewayStore.setState({ isConnected: false });
});

const ROW = {
  id: 'w-row-1',
  surface: '学校',
  reading: 'がっこう',
  pos: '名詞',
  gloss: '学校',
  source: '原书整理',
  examples: [{ text: '学校へ行きます。', translation: '去学校。' }],
} as const;

const renderList = async (enableAi?: boolean) => {
  dom = await setupDom(true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  await act(async () => dom!.root.render(
    <QueryClientProvider client={client!}>
      <StructuredVocabularyList words={[ROW as unknown as Parameters<typeof StructuredVocabularyList>[0]['words'][number]]} {...(enableAi ? { aiPanel: TextbookWordAiPanel } : {})} />
    </QueryClientProvider>,
  ));
  return dom.dom.window.document;
};

it('教材行默认无 AI 入口；传入讲解组件后可展开讲透面板', async () => {
  const plain = await renderList();
  expect(plain.querySelector('article h4')?.textContent).toBe('学校');
  expect([...plain.querySelectorAll('button')].some(b => b.textContent === 'AI 讲透')).toBe(false);
  dom?.teardown(); dom = undefined; client?.clear(); client = undefined;

  const doc = await renderList(true);
  const toggle = [...doc.querySelectorAll('article button')].find((b): b is HTMLButtonElement => b.textContent === 'AI 讲透');
  expect(toggle).toBeTruthy();
  expect(doc.querySelector('[aria-label="AI 讲透：学校"]')).toBeNull();
  await act(async () => toggle!.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  expect(doc.querySelector('[aria-label="AI 讲透：学校"]')).toBeTruthy();
  expect([...doc.querySelectorAll('button')].some(b => b.textContent === '生成讲解')).toBe(true);
  await act(async () => toggle!.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  expect(doc.querySelector('[aria-label="AI 讲透：学校"]')).toBeNull();
});

it('生成讲解分别传递教材行或全局词 ID，不把内部 ID 写进聊天正文', async () => {
  const sent: StreamTurnOptions[] = [];
  const original = gatewayClient.sendTurnStream;
  gatewayClient.sendTurnStream = options => { sent.push(options); return true; };
  globalThis.fetch = Object.assign(async () => { throw new Error('offline fixture'); }, {
    preconnect: originalFetch.preconnect,
  });
  useGatewayStore.setState({ isConnected: true });
  try {
    const doc = await renderList(true);
    const click = async (label: string) => {
      const button = [...doc.querySelectorAll('button')].find(item => item.textContent === label);
      expect(button).toBeTruthy();
      await act(async () => { button!.click(); });
    };
    await click('AI 讲透');
    await click('生成讲解');
    await act(async () => dom!.root.render(
      <QueryClientProvider client={client!}>
        <WordAiPanel word={{ id: 'global-1', word: '学校', reading: 'がっこう', language: 'ja',
          meaning: '学校', sources: [], collected: false, level: 'N5' }} />
      </QueryClientProvider>,
    ));
    await click('生成讲解');
    expect(sent.map(item => item.agentOptions?.vocabularyTarget)).toEqual([
      { textbookVocabularyId: ROW.id }, { vocabularyId: 'global-1', language: 'ja' },
    ]);
    expect(sent[0]?.input).not.toContain(ROW.id);
    expect(sent[1]?.input).not.toContain('global-1');
  } finally {
    gatewayClient.sendTurnStream = original;
  }
});

it('网关缺任务工具时就地拦截：提示重启网关，不发送回合', async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input).includes('/api/agent/tools')) {
      // 旧网关：端点不存在（404 HTML，非 JSON）。
      return new Response('<html>not found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } });
    }
    throw new Error(`unexpected fetch ${String(input)}`);
  }) as typeof fetch;
  useGatewayStore.setState({ isConnected: true });
  const doc = await renderList(true);
  const toggle = [...doc.querySelectorAll('article button')].find((b): b is HTMLButtonElement => b.textContent === 'AI 讲透');
  await act(async () => toggle!.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  const generate = [...doc.querySelectorAll('button')].find((b): b is HTMLButtonElement => b.textContent === '生成讲解');
  expect(generate).toBeTruthy();
  await act(async () => generate!.click());
  for (let i = 0; i < 50 && !doc.querySelector('[aria-label="AI 讲透：学校"]')?.textContent?.includes('缺少任务所需工具'); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  expect(doc.querySelector('[aria-label="AI 讲透：学校"]')?.textContent).toContain('缺少任务所需工具');
  expect(doc.querySelector('[aria-label="AI 讲透：学校"]')?.textContent).toContain('vocabulary.learning.context');
});
