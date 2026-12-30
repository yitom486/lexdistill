import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('桌面离线读取语音目录、重试和切换试音文案，本机合成与停止均走 Rust', async () => {
  if (process.env['LEX_TTS_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_TTS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const providers = [{ id: 'first', displayName: '默认引擎' }, { id: 'saved', displayName: '指定引擎' }];
  const catalog = { defaultProvider: 'first', providers, previewTexts: { en: 'Morning', ja: '朝です', ko: '아침' } };
  let response: unknown = { ...catalog, previewTexts: { en: 'Morning' } };
  const calls: unknown[][] = [];
  const http: string[] = [];
  const bodies: unknown[] = [];
  let hold = false;
  let release: (() => void) | undefined;
  const invoke = async (cmd: string, args?: unknown) => {
    calls.push([cmd, args]);
    if (cmd === 'local_stop_speech') { release?.(); return; }
    if (cmd === 'local_synthesize_speech') {
      if (hold) await new Promise<void>(resolve => { release = resolve; });
      throw '语音测试已停止';
    }
    if (cmd !== 'local_tts_defaults') throw new Error(cmd);
    return response;
  };
  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 160 && !check(); i++) await act(async () => { await Bun.sleep(10); });
    expect(check()).toBe(true);
  };
  const has = (text: string) => !!doc.body.textContent?.includes(text);
  try {
    onlineManager.setOnline(false);
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      http.push(new URL(String(url)).pathname);
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return Response.json({ error: 'controlled stop' }, { status: 503 });
    }, { preconnect: original.preconnect });
    const { TtsStudioSettings } = await import('../../components/TtsStudioSettings.js');
    const { useTtsStore } = await import('../../stores/useTtsStore.js');
    const state = useTtsStore.getState();
    state.setPreferredService('saved');
    state.setProviderApiKey('saved', 'test-only');
    state.setVoiceId('sample');
    state.setSaveAudioCache(false);
    const render = (lang: 'JA' | 'EN' | 'KO') => act(async () => {
      dom.root.render(<QueryClientProvider client={client}><TtsStudioSettings lang={lang} /></QueryClientProvider>);
    });
    await render('EN');
    await waitFor(() => has('试音文案读取失败'));
    expect(has('网关')).toBe(false);
    expect(has('名称待确认')).toBe(true);
    expect(http).toEqual([]);
    expect(calls).toEqual([['local_tts_defaults', undefined]]);
    response = catalog;
    const retry = [...doc.querySelectorAll('button')].find(b => b.textContent === '重新读取');
    await act(async () => retry!.click());
    await waitFor(() => has('Morning') && has('当前选择：指定引擎'));
    expect(useTtsStore.getState().preferredService).toBe('saved');
    expect(useTtsStore.getState().voiceId).toBe('sample');
    await render('JA');
    expect(has('朝です')).toBe(true);
    await render('KO');
    expect(has('아침')).toBe(true);
    expect(calls).toHaveLength(2);
    expect(http).toEqual([]);

    // The test endpoint rejects each stream request without generating audio.
    const speak = () => act(async () => state.speak('아침', { lang: 'KO', purpose: 'preview' }));
    await speak();
    expect(calls).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ provider: 'saved', text: '아침' });
    await act(async () => state.setPreferredService(''));
    for (const invalid of [{ ...catalog, defaultProvider: 'saved' }, { ...catalog, providers: [...providers, providers[0]] }]) {
      response = invalid;
      await speak();
      expect(http).toHaveLength(1);
    }
    response = catalog;
    await speak();
    expect(bodies[1]).toMatchObject({ provider: 'first', text: '아침' });
    expect(http).toEqual(['/api/tts-studio/tts/stream', '/api/tts-studio/tts/stream']);
    expect(calls.every(([cmd, args]) => cmd === 'local_tts_defaults' && args === undefined)).toBe(true);
    const { default: LocalSpeech } = await import('../../components/review/LocalSpeech.js');
    await act(async () => {
      dom.root.render(<QueryClientProvider client={client}><LocalSpeech lang="KO" /></QueryClientProvider>);
    });
    await waitFor(() => has('使用本机语音服务'));
    const activate = [...doc.querySelectorAll('button')].find(b => b.textContent === '使用本机语音服务');
    await act(async () => activate!.click());
    await act(async () => {
      state.setLocalBaseUrl('http://127.0.0.1:8000/v1');
      state.setVoiceId('anna');
      state.setModelId('voice-1');
      state.setProviderApiKey('azure','other-key');
    });
    await waitFor(() => has('试听内容'));
    await speak();
    expect(calls.at(-1)).toEqual(['local_synthesize_speech', {
      requestId: expect.any(String), request: { endpoint:'http://127.0.0.1:8000/v1',
        model:'voice-1', voice:'anna', text:'아침', speed:state.rate, key:null },
    }]);
    expect(http).toHaveLength(2);
    await act(async () => {
      state.setLocalVoice('KO', { modelId: 'korean', voiceId: 'min' });
      state.setLocalVoice('JA', { modelId: 'japanese', voiceId: 'haru' });
    });
    for (const [lang, model, voice] of [['KO', 'korean', 'min'], ['JA', 'japanese', 'haru'], ['EN', 'voice-1', 'anna']] as const) {
      await act(async () => state.speak('Test', { lang, purpose: 'preview' }));
      expect(calls.at(-1)).toMatchObject(['local_synthesize_speech', { request: { model, voice } }]);
    }
    const before = calls.length;
    await act(async () => state.setLocalVoice('KO', { modelId: 'korean', voiceId: '' }));
    await speak();
    expect(calls.length).toBe(before);
    await act(async () => state.setLocalVoice('KO', null));
    await speak();
    expect(calls.at(-1)).toMatchObject(['local_synthesize_speech', { request: { model: 'voice-1', voice: 'anna' } }]);
    hold = true;
    let pending: Promise<void> | undefined;
    await act(async () => { pending = state.speak('取消测试', { lang: 'KO', purpose: 'preview' }); });
    await waitFor(() => !!release);
    const issued = calls.at(-1)?.[1] as { requestId: string };
    await act(async () => { state.stop(); await pending; });
    expect(calls.at(-1)).toEqual(['local_stop_speech', { requestId:issued.requestId }]);
    expect(useTtsStore.getState().isSpeaking).toBe(false);
    expect(http).toHaveLength(2);
  } finally {
    dom.teardown();
    client.clear();
    onlineManager.setOnline(online);
    globalThis.fetch = original;
  }
}, 30000);
