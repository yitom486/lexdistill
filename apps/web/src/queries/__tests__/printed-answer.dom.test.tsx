import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('印刷答案遇到本地保存错误可直接重试，未调用第二次识别', async () => {
  const dom = await setupDom(true);
  const client = new QueryClient();
  const original = globalThis.fetch;
  const { usePreferencesStore } = await import('../../stores/usePreferencesStore.js');
  const prefs = usePreferencesStore.getState();
  const requests: string[] = [];
  const receipt = { token: 'f'.repeat(64), expiresAt: new Date(Date.now() + 300000).toISOString() };
  const group = { lesson: '第1课', group: '练习', slots: [{ number: 1, answers: ['です'] }] };
  const model = { runtimeId: 'test', modelId: 'test', effort: null };
  const key = {
    ...group,
    page: 1,
    model: model.modelId,
    runtime: model.runtimeId,
    confirmedAt: new Date().toISOString(),
    fingerprint: 'a'.repeat(64),
  };
  try {
    usePreferencesStore.setState({ agentRuntimeId: 'test', coachModelId: 'test' });
    const { PrintedAnswerReview } = await import('../../components/textbook/preview/PrintedAnswerReview.js');
    globalThis.fetch = Object.assign(
      async (url: Parameters<typeof fetch>[0]) => {
        const method = String(url).split('/').at(-1)!;
        requests.push(method);
        switch (method) {
          case 'locate':
            return Response.json({ lesson: '第1课', group: '练习', first: 1, count: 1, hintPage: 1 });
          case 'preview':
            return Response.json({ page: 1, png: 'AQ==', ...receipt });
          case 'read':
            return Response.json({ page: 1, result: group, model, ...receipt });
          case 'confirm':
            return requests.length === 4
              ? Response.json(
                  {
                    success: false,
                    error: { code: 'E_PRINTED_STORAGE', userMessage: '暂时无法保存', retryable: true },
                  },
                  { status: 500 }
                )
              : Response.json(key);
          default:
            throw new Error('unexpected request');
        }
      },
      { preconnect: original.preconnect }
    );
    await act(async () =>
      dom.root.render(
        <QueryClientProvider client={client}>
          <PrintedAnswerReview exerciseRef={{ documentId: 'doc', chapterId: 'lesson', exerciseId: 'test' }} />
        </QueryClientProvider>
      )
    );
    async function click(label: string) {
      const button = Array.from(dom.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(label)
      );
      expect(button?.disabled).toBe(false);
      await act(async () => {
        button!.click();
        await Bun.sleep(10);
      });
    }
    await click('核对原书答案');
    await act(async () => {
      const input = dom.container.querySelector('input[type=text],input:not([type])');
      expect(input).toBeTruthy();
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        '/demo.pdf'
      );
      input!.dispatchEvent(new dom.dom.window.Event('input', { bubbles: true }));
    });
    await click('本地预览');
    await click('发送此页并识别');
    await click('确认与原书一致');
    expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('暂时无法保存');
    await click('重试保存');
    expect(dom.container.textContent).toContain('已核对');
    expect(requests).toEqual(['locate', 'preview', 'read', 'confirm', 'confirm']);
  } finally {
    await act(async () => dom.root.render(null));
    usePreferencesStore.setState(prefs);
    globalThis.fetch = original;
    client.clear();
    dom.teardown();
  }
}, 15000);
