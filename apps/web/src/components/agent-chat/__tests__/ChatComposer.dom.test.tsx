import { afterEach, expect, it, mock } from 'bun:test';
import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatComposer } from '../ChatComposer.js';
import { act, setupDom, type DomHandle } from '../../toc/__tests__/dom-setup.js';
import { usePreferencesStore } from '../../../stores/usePreferencesStore.js';

let dom: DomHandle | undefined;
const originalFetch = globalThis.fetch;

afterEach(() => {
  dom?.teardown();
  dom = undefined;
  globalThis.fetch = originalFetch;
  usePreferencesStore.setState({ agentRuntimeId: '', coachModelId: '', coachEffort: '' });
});

it('ChatComposer: 输入、IME 输入法守卫与回车发送逻辑验证', async () => {
  dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  globalThis.fetch = (async () => Response.json({ models: [], efforts: [] })) as unknown as typeof fetch;

  const sendMock = mock((_val: string) => {});
  const setInputMock = mock((_val: string) => {});
  const interruptMock = mock(() => {});
  const enqueueMock = mock(() => {});

  let currentInput = '';
  const setInput = (val: string) => {
    currentInput = val;
    setInputMock(val);
  };

  const render = async (busy = false, inputVal = '') => {
    await act(async () => {
      dom!.root.render(
        <QueryClientProvider client={client}>
          <ChatComposer
            input={inputVal}
            setInput={setInput}
            send={sendMock}
            busy={busy}
            composerSettingsOpen={false}
            setComposerSettingsOpen={() => {}}
            composerSettingsNonDefault={false}
            coachApprovalPolicy="never"
            setCoachApprovalPolicy={() => {}}
            coachEffort=""
            setCoachEffort={() => {}}
            coachModelId=""
            setCoachModelId={() => {}}
            enqueueQueued={enqueueMock}
            interrupt={interruptMock}
            queueMessage={{ isPending: false }}
            coachThreadId="test-thread"
            runtimeId="codex-native"
          />
        </QueryClientProvider>
      );
    });
  };

  await render(false, '');

  const textarea = doc.querySelector('textarea') as HTMLTextAreaElement;
  expect(textarea).not.toBeNull();
  expect(textarea.placeholder).toContain('Enter 发送');

  // 1. 空白内容按 Enter：不触发 send
  const enterEvent = new dom.dom.window.KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
  });
  textarea.dispatchEvent(enterEvent);
  expect(sendMock).toHaveBeenCalledTimes(0);

  // 2. 有内容，但在 IME 拼音输入法组合状态中：不触发 send
  await render(false, '你好');
  const compStart = new dom.dom.window.CompositionEvent('compositionstart', { bubbles: true });
  textarea.dispatchEvent(compStart);

  textarea.dispatchEvent(enterEvent);
  expect(sendMock).toHaveBeenCalledTimes(0);

  // 3. IME keyCode 229 守卫：不触发 send
  const ime229Event = new dom.dom.window.KeyboardEvent('keydown', {
    key: 'Enter',
    keyCode: 229,
    bubbles: true,
    cancelable: true,
  } as unknown as KeyboardEventInit);
  textarea.dispatchEvent(ime229Event);
  expect(sendMock).toHaveBeenCalledTimes(0);

  // 4. 输入法上屏结束（compositionend），正常按 Enter 发送
  const compEnd = new dom.dom.window.CompositionEvent('compositionend', { bubbles: true });
  textarea.dispatchEvent(compEnd);

  textarea.dispatchEvent(enterEvent);
  expect(sendMock).toHaveBeenCalledTimes(1);
  expect(sendMock).toHaveBeenCalledWith('你好');

  // 5. Shift+Enter 换行：不触发 send
  const shiftEnterEvent = new dom.dom.window.KeyboardEvent('keydown', {
    key: 'Enter',
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  textarea.dispatchEvent(shiftEnterEvent);
  expect(sendMock).toHaveBeenCalledTimes(1);

  // 6. busy 状态下：placeholder 改变，并提供停止、排队与追加引导操作
  //    （输入区形态由 @yitom/chat-ui 的 ChatComposer 提供，控件语义以 aria-label 为准）
  await render(true, '请详细解释');
  const busyTextarea = doc.querySelector('textarea') as HTMLTextAreaElement;
  expect(busyTextarea.placeholder).toContain('生成中：Enter 追加引导');

  const stopBtn = doc.querySelector('button[aria-label="停止生成"]') as HTMLButtonElement;
  expect(stopBtn).not.toBeNull();
  await act(async () => {
    stopBtn.click();
  });
  expect(interruptMock).toHaveBeenCalledTimes(1);

  const steerBtn = doc.querySelector('button[aria-label="发送"]') as HTMLButtonElement;
  expect(steerBtn).not.toBeNull();
  await act(async () => {
    steerBtn.click();
  });
  expect(sendMock).toHaveBeenCalledTimes(2);
  expect(sendMock).toHaveBeenLastCalledWith('请详细解释');

  const queueBtn = doc.querySelector('button[aria-label="加入下一轮队列"]') as HTMLButtonElement;
  expect(queueBtn).not.toBeNull();
  await act(async () => {
    queueBtn.click();
  });
  expect(enqueueMock).toHaveBeenCalledTimes(1);

  client.clear();
});


it('keeps voice opt-in, drops late permission and releases the selected mic on scope change', async () => {
  dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const send = mock(() => {});
  const granted = Promise.withResolvers<MediaStream>();
  const stop = mock(() => {});
  const track: {stop: () => void; onended: (() => void) | null} = { stop, onended: null };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const request = mock(async (_constraints: MediaStreamConstraints) => granted.promise);
  const { useAudioInputStore } = await import('../../../stores/useAudioInputStore.js');
  const device = useAudioInputStore.getState().preferredDeviceId;
  const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const recorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  const decoder = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext');
  class Recorder {
    state = 'inactive';
    start() { this.state = 'recording'; }
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => Promise<void>;
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['sample']) });
        void this.onstop?.();
      });
    }
  }
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: Recorder });
  Object.defineProperty(globalThis, 'OfflineAudioContext', { configurable: true, value: class {
    async decodeAudioData() {
      return { length: 2, sampleRate: 16000, numberOfChannels: 1, getChannelData: () => [0.5, -0.5] };
    }
  } });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: request } });
  useAudioInputStore.setState({ preferredDeviceId: 'preferred' });
  const render = async (model: string, scope?: string) => {
    client.setQueryData(['agent', 'runtime-options', 'codex-native', model], {
      models: [{ value: model, label: model }], efforts: [], audioPromptSupport: model,
    });
    await act(async () => {
      dom!.root.render(<QueryClientProvider client={client}>
        <ChatComposer input="" setInput={() => {}} send={send} busy={false} composerSettingsOpen={false}
          setComposerSettingsOpen={() => {}} composerSettingsNonDefault={false} coachApprovalPolicy="never"
          setCoachApprovalPolicy={() => {}} coachEffort="" setCoachEffort={() => {}} coachModelId={model}
          setCoachModelId={() => {}} enqueueQueued={() => {}} interrupt={() => {}} queueMessage={{ isPending: false }}
          coachThreadId="" runtimeId="codex-native" voiceScope={scope} />
      </QueryClientProvider>);
    });
  };
  const start = async () => act(async () => {
    const button = [...doc.querySelectorAll('button')].find(item => item.textContent?.includes('开始录音'));
    expect(button).toBeDefined();
    button!.click();
  });
  try {
    await render('unsupported', 'ja');
    expect(doc.body.textContent).toContain('不支持原音');
    expect(request).not.toHaveBeenCalled();
    await render('supported', 'ja');
    await start();
    expect(request.mock.calls[0]?.[0].audio).toMatchObject({ deviceId: { exact: 'preferred' } });
    await render('unknown', 'ja');
    await act(async () => { granted.resolve(stream); });
    expect(stop).toHaveBeenCalledTimes(1);
    await render('supported', 'ja');
    await start();
    expect(doc.body.textContent).toContain('结束录音');
    await render('supported');
    expect(stop).toHaveBeenCalledTimes(2);
    request.mockImplementationOnce(async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); });
    await render('supported', 'en');
    await start();
    expect(doc.body.textContent).toContain('权限被拒绝');
    await start();
    await act(async () => { track.onended?.(); });
    expect(doc.body.textContent).toContain('连接已断开');
    const click = async (label: string) => act(async () => {
      const button = [...doc.querySelectorAll('button')].find(item => item.textContent === label);
      expect(button).toBeDefined();
      button!.click();
    });
    await start();
    await click('结束录音');
    await click('丢弃录音');
    expect(send).not.toHaveBeenCalled();
    await start();
    await click('结束录音');
    expect(send).not.toHaveBeenCalled();
    await click('发送原音');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('', { mimeType: 'audio/wav', data: expect.stringMatching(/^UklGR/) });
    expect(stop).toHaveBeenCalledTimes(5);
  } finally {
    await act(async () => { dom!.root.render(null); });
    for (const [obj, key, value] of [[navigator, 'mediaDevices', previous], [globalThis, 'MediaRecorder', recorder],
      [globalThis, 'OfflineAudioContext', decoder]] as const) {
      if (value) Object.defineProperty(obj, key, value);
      else Reflect.deleteProperty(obj, key);
    }
    useAudioInputStore.setState({ preferredDeviceId: device });
    client.clear();
  }
});
