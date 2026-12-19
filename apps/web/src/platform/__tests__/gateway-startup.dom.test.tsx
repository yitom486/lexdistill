import { expect, it } from 'bun:test';
import React from 'react';
import { progressFixture } from './progress-fixture.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('桌面端拒绝开发端口和异常健康响应，重试成功才挂载学习入口', async () => {
  if (process.env['LEX_BOOT_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEX_BOOT_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const original = globalThis.fetch;
  const client = new QueryClient();
  const doc = dom.dom.window.document;
  const calls: string[] = [];
  const waitFor = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await act(async () => { await Bun.sleep(10); });
    expect(ready()).toBe(true);
  };
  try {
    let port = 8080;
    let wrongService = true;
    let cold = true;
    let hold = false;
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    const invoke = async (name: string) => {
      if (name === 'local_learning_progress') return progressFixture('en');
      if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
      if (name !== 'gateway_connection') return false;
      if (hold) await delayed;
      return { port, http_url: 'http://localhost:' + port, ws_url: 'ws://localhost:' + port + '/ws' };
    };
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } } });
    globalThis.fetch = (async (url, init) => {
      calls.push(String(url));
      expect(init?.redirect).toBe('error');
      if (!wrongService && cold) {
        cold = false;
        throw new TypeError('Connection refused');
      }
      return Response.json({ status: 'ok', service: wrongService ? 'other' : 'LexDistill Agent Gateway',
        bootId: 'boot', port });
    }) as typeof fetch;
    const { configureGatewayForRuntime } = await import('../gateway-runtime.js');
    await expect(configureGatewayForRuntime()).rejects.toThrow();
    port = 39451;
    hold = true;
    const stopped = new AbortController();
    const request = configureGatewayForRuntime(stopped.signal);
    stopped.abort();
    await expect(request).rejects.toThrow();
    await expect(configureGatewayForRuntime()).rejects.toThrow('未就绪');
    release();
    await Bun.sleep(10);
    hold = false;
    expect(calls).toEqual([]);
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const api = await import('../../lib/api-client.js');
    const retry = async () => act(async () => {
      Array.from(doc.querySelectorAll('button')).find(b => b.textContent === '重新连接')!.click();
    });
    port = 39452;
    await act(async () => dom.root.render(
      <QueryClientProvider client={client}><GatewayStartup><p>学习已挂载</p></GatewayStartup></QueryClientProvider>
    ));
    await waitFor(() => !!doc.querySelector('[role="alert"]'));
    expect(doc.body.textContent).not.toContain('学习已挂载');
    expect(api.GATEWAY_BASE_URL).not.toContain('39452');
    await act(async () => Array.from(doc.querySelectorAll('button')).find(b => b.textContent === '本地复习')!.click());
    await waitFor(() => doc.body.textContent!.includes('这个语种还没有卡片'));
    await act(async () => Array.from(doc.querySelectorAll('button')).find(b => b.textContent === '返回连接页')!.click());
    wrongService = false;
    await retry();
    await waitFor(() => doc.body.textContent!.includes('学习已挂载'));
    expect(calls).toEqual(Array(3).fill('http://localhost:39452/api/health'));
    expect(api.GATEWAY_BASE_URL).toBe('http://localhost:39452');
  } finally {
    globalThis.fetch = original;
    dom.teardown();
    client.clear();
  }
}, 15000);
