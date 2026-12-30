import { expect, it, mock } from 'bun:test';
import React, { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { act, setupDom, type DomHandle } from '../../toc/__tests__/dom-setup.js';
/**
 * UI-R07 助教会话边界：受控网关 + 真容器行为（非浅层 markup）。
 * 覆盖：欢迎语去内部术语、两导师会话归属隔离、未连接/连接/流式/失败/重试/
 * 中断停止、审批、关闭后面板不可 Tab 到达 + 焦点恢复、重开不隐式新请求、
 * 手动阅读粘底。隔离环境，不碰用户历史/运行时配置，不调付费 AI/TTS。
 */

const BANNED = ['Gateway', '台账', 'thread', 'ephemeral', 'steer', '流式推送', '骨架', 'interim'];

if (process.env['LINGUA_TUTOR_CHILD'] !== '1') {
  it('tutor session states (child isolation)', async () => {
    const child = Bun.spawn([process.execPath, 'test', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LINGUA_TUTOR_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
  }, 20_000);
} else {

let dom: DomHandle | undefined;

async function freshDom() {
  dom?.teardown();
  dom = await setupDom(true);
  // jsdom 无滚动布局：补 scrollIntoView 空实现（真实浏览器原生支持，不改产品代码）
  const el = (globalThis as Record<string, unknown>)['Element'] as { prototype: { scrollIntoView?: unknown } } | undefined;
  if (el && typeof el.prototype.scrollIntoView !== 'function') {
    el.prototype.scrollIntoView = function () {};
  }
  return dom;
}

const order: string[] = [];
function mockInfra() {
  mock.module('../../../utils/audio.js', () => ({
    speechStudio: { stop: () => order.push('stop') },
    sound: { playClick() {}, playCorrect() {}, playMistake() {} },
  }));
  mock.module('sonner', () => ({
    toast: { info() {}, error() {}, success() {}, warning() {} },
  }));
  mock.module('../../UnifiedTtsPlayer.js', () => ({
    UnifiedTtsPlayer: () => null,
  }));
  mock.module('../magicui/index.js', () => ({
    BorderBeam: () => null,
  }));
}

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
}

it('欢迎语与轨道文案不含内部术语', async () => {
  const { buildTutorFreeGreeting, buildTutorOpeningGreeting, getTutorTrackCopy } = await import('../../../copy/tutor-track-copy.js');
  const ctx = { questionText: 'Q', correctAnswer: 'A', userAnswer: 'B', explanation: '因为…', skillTag: '助词' };
  const texts = [
    buildTutorFreeGreeting('ja'),
    buildTutorFreeGreeting('en'),
    buildTutorOpeningGreeting('ja', ctx, false),
    buildTutorOpeningGreeting('ja', ctx, true),
    getTutorTrackCopy('ko').headerHint,
    getTutorTrackCopy('en').headerHint,
  ];
  for (const t of texts) {
    for (const banned of BANNED) {
      expect(t.includes(banned)).toBe(false);
    }
  }
  // 离线欢迎语给出可操作后路（重发），不是死胡同
  expect(buildTutorOpeningGreeting('ja', ctx, true)).toContain('重发');
});

it('两导师会话归属隔离：题目 EXPLAIN/QUESTION vs 自由 FREE_COACH', async () => {
  const { buildTutorClientSnapshot } = await import('../../ai-tutor/tutorSnapshot.js');
  const { buildCoachClientSnapshot } = await import('../coachSnapshot.js');
  const tutor = buildTutorClientSnapshot(
    { questionText: 'Q', correctAnswer: 'A', userAnswer: 'B', explanation: 'E', skillTag: '助词' },
    'QUIZ',
    { targetLanguage: 'ja', overallLevel: 'N3' }
  );
  expect(tutor.userIntentHint).toBe('EXPLAIN');
  expect(tutor.learnerLevel).toBe('UNKNOWN');
  expect((tutor.focus as { kind: string }).kind).toBe('QUESTION');
  const coach = buildCoachClientSnapshot({ track: 'ja', learnerLevel: 'N3', activeTab: 'QUIZ', readingDocumentId: null, readingSurface: null });
  expect(coach.userIntentHint).toBe('FREE_COACH');
  expect(coach.learnerLevel).toBe('UNKNOWN');
  expect('focus' in coach).toBe(false);
  const coachReading = buildCoachClientSnapshot({ track: 'ja', learnerLevel: 'N3', activeTab: 'READING', readingDocumentId: 'd1', readingSurface: '课文' });
  expect((coachReading.focus as { kind: string }).kind).toBe('READING_PASSAGE');
  expect(JSON.stringify(coachReading)).not.toContain('QUESTION');
});

it('面板位置归一化：默认右上 + 视口钳制', async () => {
  const { resolvePanelPos } = await import('../../ai-tutor/useDragPanel.js');
  expect(resolvePanelPos(null, 448, { w: 1440, h: 900 })).toEqual({ right: 16, top: 99 });
  const clamped = resolvePanelPos({ right: -10000, top: 5000 }, 448, { w: 1440, h: 900 });
  expect(clamped.right).toBe(-(448 - 120));
  expect(clamped.top).toBe(900 - 60);
});

it('自由导师轮次：离线→在线→steer→中断→审批→重试', async () => {
  await freshDom();
  mockInfra();
  const { useChatTurn } = await import('../use-chat-turn.js');
  const { useCoachSession } = await import('../coach-session.js');
  const doc = dom!.dom.window.document;
  const holder: { current: any } = { current: null };

  function makeFakeGateway(connected: boolean) {
    const calls = { sendTurnStream: [] as any[], queue: [] as any[], steer: [] as any[], interrupt: [] as any[], approval: [] as any[] };
    let captured: any = null;
    const gateway = {
      isConnected: connected,
      sendTurnStream: (opts: any) => { calls.sendTurnStream.push(opts); captured = opts; return true; },
      startQueueStream: (opts: any) => { calls.queue.push(opts); captured = opts; return true; },
      interruptTurn: (lane?: string) => { order.push('interrupt'); calls.interrupt.push(lane); return true; },
      steerTurn: (msg: string, lane?: string) => { calls.steer.push([msg, lane]); return true; },
      respondApproval: (id: string, d: string) => { calls.approval.push([id, d]); },
    };
    return { calls, gateway, getCaptured: () => captured };
  }

  const conduit = makeFakeGateway(false);
  let coachThread = '';
  const client = makeClient();
  const stateOf = () => holder.current.getState();

  function Harness({ gw }: { gw: any }) {
    const { session, messages, busy, health } = useCoachSession('ja', coachThread, 'selected-runtime', []);
    const [input, setInput] = useState('');
    const queryClient = useQueryClient();
    const api = useChatTurn({
      runtimeId: 'selected-runtime', gateway: gw, session, canStartQueued: () => true,
      snapshot: () => ({}),
      track: 'ja', setInput, coachModelId: '', coachEffort: '', coachApprovalPolicy: 'never',
      coachThreadId: coachThread, coachPersistThread: true,
      setCoachThreadId: (v: string) => { session.threadId = coachThread = v; }, queryClient, refetchAgentStatus: () => {},
    });
    useEffect(() => {
      holder.current = { ...api, getState: () => ({ messages, busy, health, input }) };
    });
    return null;
  }

  await act(async () => {
    dom!.root.render(<QueryClientProvider client={client}><Harness gw={conduit.gateway} /></QueryClientProvider>);
  });

  // 离线发送：不调网关，落本地兜底 + 可读失败态
  await act(async () => { await holder.current.send('助词に和で的区别'); });
  expect(conduit.calls.sendTurnStream.length).toBe(0);
  expect(stateOf().health.state).toBe('failed');
  expect(stateOf().health.message).toContain('导师服务未连接');
  expect(stateOf().messages.length).toBe(2);

  // 上线：FREE_COACH + coach 通道
  const online = makeFakeGateway(true);
  await act(async () => {
    dom!.root.render(<QueryClientProvider client={client}><Harness gw={online.gateway} /></QueryClientProvider>);
  });
  await act(async () => { await holder.current.send('请讲透「から」的用法'); });
  expect(online.calls.sendTurnStream.length).toBe(1);
  expect(online.getCaptured().intent).toBe('FREE_COACH');
  expect(online.getCaptured().agentOptions.lane).toBe('coach');
  expect(stateOf().busy).toBe(true);

  // 生成中追问走 steer，不新开轮次
  await act(async () => { await holder.current.send('再补一个例句'); });
  expect(online.calls.steer).toEqual([['再补一个例句', 'coach']]);
  expect(online.calls.sendTurnStream.length).toBe(1);

  // 流式增量落气泡
  await act(async () => { online.getCaptured().onDelta('から', 'から表示起点'); });
  expect(stateOf().messages.some((m: any) => m.text === 'から表示起点')).toBe(true);

  // 审批：挂起卡 + 本地即时接受态
  await act(async () => {
    online.getCaptured().onApprovalRequest({ approvalId: 'a1', action: '查词', description: '查「から」', riskLevel: 'low' });
  });
  expect(stateOf().messages.some((m: any) => m.approval?.status === 'pending')).toBe(true);
  await act(async () => { dom!.root.render(null); });
  expect(online.calls.interrupt).toEqual([]);
  await act(async () => {
    dom!.root.render(<QueryClientProvider client={client}><Harness gw={online.gateway} /></QueryClientProvider>);
  });
  expect(online.calls.sendTurnStream).toHaveLength(1);
  expect(stateOf().messages.filter((m: any) => m.approval?.status === 'pending')).toHaveLength(1);
  await act(async () => { holder.current.respondApproval('a1', 'accept'); });
  expect(online.calls.approval).toEqual([['a1', 'accept']]);
  expect(stateOf().messages.find((m: any) => m.approval?.approvalId === 'a1').approval.status).toBe('accepted');

  // 发送请求时仍忙，只有网关确认后才能结束本轮。
  const cancelledTurn = online.getCaptured();
  await act(async () => { holder.current.interrupt(); });
  expect(online.calls.interrupt).toEqual(['coach']);
  expect(order.slice(-2)).toEqual(['stop', 'interrupt']);
  expect(stateOf().busy).toBe(true);
  expect(stateOf().health.state).toBe('running');
  await act(async () => { cancelledTurn.onComplete({ status: 'INTERRUPTED', finalOutput: '', failure: { userMessage: '本轮已中断。' } }); });
  expect(stateOf().health.state).toBe('idle');
  expect(stateOf().busy).toBe(false);
  expect(stateOf().messages.every((m: any) => !m.streaming)).toBe(true);
  await act(async () => { cancelledTurn.onDelta('迟到', '取消后不应出现'); });
  expect(stateOf().messages.every((m: any) => !m.streaming)).toBe(true);
  expect(stateOf().messages.some((m: any) => m.text === '取消后不应出现')).toBe(false);

  // 完成结算：线程归属 + 健康态
  await act(async () => { await holder.current.send('第二问'); });
  await act(async () => { cancelledTurn.onComplete({ finalOutput: '旧结果', threadId: 'wrong-thread' }); });
  expect(coachThread).toBe('');
  expect(stateOf().busy).toBe(true);
  await act(async () => {
    online.getCaptured().onComplete({ status: 'COMPLETED', outcome: 'streamed', finalOutput: '答：…', threadId: 't-coach-1', queueRemaining: 0 });
  });
  expect(coachThread).toBe('t-coach-1');
  expect(stateOf().health.state).toBe('healthy');
  expect(stateOf().busy).toBe(false);

  // 重试重发上一问，不静默换通道
  const before = online.calls.sendTurnStream.length;
  await act(async () => { holder.current.retryLastAgentTurn(); });
  expect(online.calls.sendTurnStream.length).toBe(before + 1);
  expect(online.getCaptured().agentOptions.lane).toBe('coach');
  await act(async () => { holder.current.interrupt(); });
  await act(async () => {
    online.getCaptured().onComplete({ status: 'FAILED', source: 'agent', finalOutput: '', failure: { userMessage: '引擎未确认停止。' } });
  });
  expect(stateOf().health).toEqual({ state: 'failed', message: '引擎未确认停止。' });
  await act(async () => { holder.current.startQueuedTurn(); });
  const queued = online.getCaptured();
  expect(queued.threadId).toBe('t-coach-1');
  await act(async () => { queued.onComplete({ status: 'COMPLETED', finalOutput: '队列回复', queueRemaining: 1 }); });
  await act(async () => { holder.current.interrupt(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
  expect(online.calls.queue).toHaveLength(1);
  await act(async () => { holder.current.startQueuedTurn(); });
  const recovered = online.getCaptured();
  await act(async () => {
    recovered.onComplete({ status: 'COMPLETED', finalOutput: '断线前的结果', queueRemaining: 3, recovered: true });
    await new Promise(resolve => setTimeout(resolve, 120));
  });
  expect(online.calls.queue).toHaveLength(2);
  expect(stateOf().messages.at(-1)?.text).toBe('断线前的结果');
  const clip = { mimeType: 'audio/wav', data: 'synthetic' };
  await act(async () => { await holder.current.send('', clip); });
  const voice = online.getCaptured();
  expect(voice.audio).toEqual(clip);
  expect(voice.agentOptions.runtimeId).toBe('selected-runtime');
  expect(JSON.stringify(stateOf())).not.toContain('synthetic');
  const beforeUnmount = online.calls.interrupt.length;
  await act(async () => { dom!.root.render(null); });
  expect(online.calls.interrupt).toHaveLength(beforeUnmount);
  await act(async () => {
    dom!.root.render(<QueryClientProvider client={client}><Harness gw={online.gateway} /></QueryClientProvider>);
  });
  expect(stateOf().busy).toBeTrue();
  await act(async () => { voice.onError(new Error('未收到回复')); });
  const count = online.calls.sendTurnStream.length;
  await act(async () => { holder.current.retryLastAgentTurn(); });
  expect(online.calls.sendTurnStream.length).toBe(count);


  client.clear();
  void doc;
});

it('题目导师流：离线不发送 + 在线 EXPLAIN/learning + 中断 + 离线重发', async () => {
  await freshDom();
  mockInfra();
  const { useTutorStream } = await import('../../ai-tutor/useTutorStream.js');
  const holder: { current: any } = { current: null };

  function Harness({ gw }: { gw: any }) {
    const api = useTutorStream({ gateway: gw, buildSnapshot: () => ({}) });
    useEffect(() => { holder.current = api; });
    return null;
  }

  const offlineGw = { isConnected: false, sendTurnStream: () => true, connect: () => {}, interruptTurn: () => {} };
  await act(async () => { dom!.root.render(<Harness gw={offlineGw} />); });
  expect(holder.current.attachStreamToMessage('m1', '你好', 'EXPLAIN')).toBe(false);

  const calls: any[] = [];
  const interrupts: string[] = [];
  let captured: any = null;
  const onlineGw = {
    isConnected: true,
    sendTurnStream: (opts: any) => { calls.push(opts); captured = opts; return true; },
    connect: () => {}, interruptTurn: (lane: string) => { interrupts.push(lane); return true; },
  };
  await act(async () => { dom!.root.render(<Harness gw={onlineGw} />); });
  await act(async () => {
    holder.current.setMessages([{ id: 'm1', sender: 'ai', text: '', createdAt: Date.now(), isStreaming: true }]);
  });
  const sent = holder.current.attachStreamToMessage('m1', '请解释', 'EXPLAIN');
  expect(sent).toBe(true);
  expect(calls[0].intent).toBe('EXPLAIN');
  expect(calls[0].agentOptions.lane).toBe('learning');
  await act(async () => { captured.onComplete({ finalOutput: '讲完了', outcome: 'streamed' }); });
  const done = holder.current.messages.find((m: any) => m.id === 'm1');
  expect(done.isStreaming).toBe(false);
  expect(done.source).toBe('streamed');

  await act(async () => {
    holder.current.setMessages([{ id: 'm2', sender: 'ai', text: '一半', createdAt: Date.now(), isStreaming: true }]);
    holder.current.attachStreamToMessage('m2', '第二问');
  });
  const cancelled = captured;
  await act(async () => { holder.current.interruptStream(); });
  const pending = holder.current.messages.find((m: any) => m.id === 'm2');
  expect(pending.isStreaming).toBe(true);
  expect(pending.text).toBe('一半');
  await act(async () => {
    cancelled.onComplete({ status: 'INTERRUPTED', finalOutput: '', failure: { userMessage: '本轮已中断。' } });
  });
  const stopped = holder.current.messages.find((m: any) => m.id === 'm2');
  expect(stopped.isStreaming).toBe(false);
  expect(stopped.text).toContain('已中断');
  expect(interrupts).toEqual(['learning']);
  await act(async () => {
    holder.current.setMessages([{ id: 'm3', sender: 'ai', text: '', createdAt: Date.now(), isStreaming: true }]);
    holder.current.setIsTyping(true);
    holder.current.attachStreamToMessage('m3', '第三问');
    cancelled.onDelta('', '旧结果');
    cancelled.onComplete({ finalOutput: '旧结果', threadId: 'wrong-thread' });
  });
  expect(holder.current.isTyping).toBe(true);
  expect(holder.current.activeStreamMsgIdRef.current).toBe('m3');
  expect(holder.current.messages[0].text).toBe('');
  await act(async () => { captured.onError(new Error('offline')); });
  const failed = holder.current.messages[0];
  expect(failed.failed).toBe(true);
  expect(failed.retryInput).toBe('第三问');
  const beforeRetry = calls.length;
  await act(async () => { holder.current.retryOfflineMessage(failed); });
  expect(calls).toHaveLength(beforeRetry + 1);
  await act(async () => { holder.current.retryOfflineMessage(failed); });
  expect(calls).toHaveLength(beforeRetry + 1);
  await act(async () => { captured.onComplete({ finalOutput: '重试成功', outcome: 'streamed' }); });
  expect(holder.current.messages[0].text).toBe('重试成功');
});

it('题目导师面板：关闭不可 Tab 到达 + 焦点恢复 + 重开不隐式新请求', async () => {
  await freshDom();
  mockInfra();
  const sendCalls: any[] = [];
  const interruptCalls: string[] = [];
  const replies: string[][] = [];
  mock.module('../../../hooks/useAgentGateway.js', () => ({
    useAgentGateway: () => ({
      isConnected: true,
      sendTurnStream: (opts: any) => { sendCalls.push(opts); return true; },
      interruptTurn: (lane: string) => { interruptCalls.push(lane); },
      respondApproval: (...args: string[]) => replies.push(args),
      connect: () => {},
    }),
  }));
  const { AiTutorDrawer } = await import('../../AiTutorDrawer.js');
  const { useUserProfileStore } = await import('../../../stores/useUserProfileStore.js');
  useUserProfileStore.setState({ profile: { ...useUserProfileStore.getState().profile, targetLanguage: 'ja' } });
  const doc = dom!.dom.window.document;
  const { usePreferencesStore: prefs } = await import('../../../stores/usePreferencesStore.js');
  const oldPreferences = prefs.getState();
  prefs.getState().setCoachScope('ja', {approvalPolicy:'session', threadId:'main-only', runtimeId:'codex-native'});
  prefs.getState().setLearningThreadId('word-only');
  const context = { id:'q-1', questionType:'READING', options:[{key:'B',text:'other option'}],
    passage:'source material', questionText: '「に」和「で」怎么选？', correctAnswer: 'に', userAnswer: 'で', explanation: '存在用に。', skillTag: '助词' };

  const opener = doc.createElement('button');
  opener.textContent = '打开导师';
  doc.body.appendChild(opener);

  await act(async () => {
    dom!.root.render(<AiTutorDrawer isOpen={false} mounted onClose={() => {}} context={context} />);
  });
  const dialog = doc.querySelector('[aria-label="题目导师"]') as HTMLElement | null;
  expect(dialog).toBeTruthy();
  expect(dialog!.style.display).toBe('none');
  expect(dialog!.getAttribute('aria-hidden')).toBe('true');
  expect(dialog!.hasAttribute('inert')).toBe(true);
  const resizer = dialog!.querySelector('[aria-label="调整题目导师宽度"]') as HTMLElement | null;
  expect(resizer?.getAttribute('tabindex')).toBe('-1');

  opener.focus();
  expect(doc.activeElement).toBe(opener);
  await act(async () => {
    dom!.root.render(<AiTutorDrawer isOpen mounted onClose={() => {}} context={context} />);
  });
  expect(dialog!.style.display).toBe('flex');
  expect(sendCalls.length).toBe(1);
  expect(sendCalls[0].intent).toBe('EXPLAIN');
  expect(sendCalls[0].agentOptions.approvalPolicy).toBe('session');
  expect(sendCalls[0].agentOptions.threadId).toBeUndefined();
  expect(sendCalls[0].contextSnapshot.focus).toMatchObject({id:'q-1',options: context.options, passage:'source material'});
  expect(dialog!.tagName).toBe('ASIDE');
  await act(async () => { sendCalls[0].onApprovalRequest({
    approvalId: 'question-approval', action: '读题', description: '确认读取本题',
  }); });
  const approval = dialog!.querySelector('[role="alert"]')!;
  expect(approval.textContent).toContain('确认读取本题');
  await act(async () => { approval.querySelector('button')!.click(); });
  expect(replies).toEqual([['question-approval', 'accept', 'learning']]);
  await act(async () => { sendCalls[0].onApprovalResolved({ approvalId: 'question-approval' }); });
  expect(dialog!.textContent).not.toContain('确认读取本题');
  await act(async () => { (dialog!.querySelector('button[aria-expanded="false"]:not([aria-haspopup])') as HTMLElement).click(); });
  expect(dialog!.textContent).toContain('source material');
  expect(dialog!.textContent).toContain('other option');

  await act(async () => { dom!.root.render(null); });
  expect(interruptCalls).toEqual([]);
  await act(async () => { sendCalls[0].onDelta('片段', '后台收到的片段'); });
  opener.focus();
  await act(async () => {
    dom!.root.render(<AiTutorDrawer isOpen mounted onClose={() => {}} context={context} />);
  });
  expect(sendCalls).toHaveLength(1);
  expect(doc.body.textContent).toContain('后台收到的片段');

  // 关闭：焦点回到打开者，且 bootstrap 不重跑
  await act(async () => {
    dom!.root.render(<AiTutorDrawer isOpen={false} mounted onClose={() => {}} context={context} />);
  });
  expect(doc.activeElement).toBe(opener);
  // 重开同一题：不隐式发起新付费请求
  await act(async () => {
    dom!.root.render(<AiTutorDrawer isOpen mounted onClose={() => {}} context={context} />);
  });
  expect(sendCalls.length).toBe(1);
  const previous = sendCalls[0];
  await act(async () => {
    dom!.root.render(<AiTutorDrawer isOpen mounted onClose={() => {}} context={{ ...context, userAnswer: '另一个答案' }} />);
  });
  expect(sendCalls).toHaveLength(2);
  expect(interruptCalls).toContain('learning');
  await act(async () => { previous.onComplete({ finalOutput: '旧题结果', threadId: 'wrong-thread' }); });
  expect(doc.body.textContent).not.toContain('旧题结果');
  await act(async () => { sendCalls[1].onComplete({finalOutput:'新题',threadId:'reading-only', outcome:'streamed'}); });
  await act(async () => {
    dom!.root.render(<AiTutorDrawer isOpen mounted onClose={() => {}} context={{...context, id:'q-2'}} />);
  });
  expect(sendCalls.at(-1).agentOptions.threadId).toBe('reading-only');
  expect(prefs.getState().learningThreadId).toBe('word-only');
  await act(async () => {
    dom!.root.render(<AiTutorDrawer isOpen mounted onClose={() => {}} context={{...context, questionType:'DICTATION'}} />);
  });
  expect(sendCalls.at(-1).agentOptions.threadId).toBeUndefined();
  await act(async () => { prefs.setState(oldPreferences); });
  // 输入态提示由包的运行状态行统一给出（旧的「导师正在组织讲解」已随自维护列表退役）
  expect(doc.body.textContent).toContain('正在思考');
});

it('题目导师离线打开：欢迎语可读 + 重发入口', async () => {
  await freshDom();
  mockInfra();
  mock.module('../../../hooks/useAgentGateway.js', () => ({
    useAgentGateway: () => ({ isConnected: false, sendTurnStream: () => false, interruptTurn: () => {}, connect: () => {} }),
  }));
  const { AiTutorDrawer } = await import('../../AiTutorDrawer.js');
  const doc = dom!.dom.window.document;
  const context = { questionText: 'Q', correctAnswer: 'A', userAnswer: undefined, explanation: 'E', skillTag: '助词' };
  await act(async () => {
    dom!.root.render(<AiTutorDrawer isOpen mounted onClose={() => {}} context={context} />);
  });
  expect(doc.body.textContent).toContain('当前未连接');
  expect(doc.body.textContent).toContain('重发');
  for (const banned of BANNED) {
    expect(doc.body.textContent!.includes(banned)).toBe(false);
  }
  const expand = [...doc.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '拓展追问');
  await act(async () => { expand?.click(); });
  expect(doc.body.textContent).not.toContain('导师正在组织讲解');
  expect(doc.querySelector('[aria-label="停止生成"]')).toBeNull();
  expect(doc.querySelectorAll('button[title="连接恢复后重新发送"]')).toHaveLength(2);
});

it('首次直接打开恢复焦点，非模态关闭不抢外部阅读焦点', async () => {
  await freshDom();
  mockInfra();
  mock.module('../../../hooks/useAgentGateway.js', () => ({
    useAgentGateway: () => ({ isConnected: false, sendTurnStream: () => false, interruptTurn: () => {}, connect: () => {} }),
  }));
  const { AiTutorDrawer } = await import('../../AiTutorDrawer.js');
  const doc = dom!.dom.window.document;
  const opener = doc.createElement('button');
  const external = doc.createElement('button');
  doc.body.append(opener, external);
  opener.focus();
  const context = { questionText: '首次打开', correctAnswer: 'A', explanation: 'E', skillTag: '语法' };
  const render = async (open: boolean) => {
    await act(async () => { dom!.root.render(<AiTutorDrawer isOpen={open} context={context} onClose={() => {}} />); });
  };
  await render(true);
  const dialog = doc.querySelector('[aria-label="题目导师"]');
  expect(doc.activeElement).toBe(dialog);
  await render(false);
  expect(doc.activeElement).toBe(opener);
  await render(true);
  external.focus();
  await render(false);
  expect(doc.activeElement).toBe(external);
});

it('自由导师列表：来源标签走尾部插槽，滚动交给通用列表', async () => {
  await freshDom();
  mockInfra();
  const { ChatMessageList } = await import('../ChatMessageList.js');
  const doc = dom!.dom.window.document;
  const endRef = { current: null as HTMLDivElement | null };
  const client = makeClient();
  const listMessages = [
    { id: 'u1', role: 'user' as const, text: '你好' },
    { id: 'a1', role: 'assistant' as const, text: '你好呀', streaming: false, source: 'agent' },
  ];
  const renderList = async () => { await act(async () => {
    dom!.root.render(
      <QueryClientProvider client={client}>
        <ChatMessageList
          queueItems={[]}
          busy={false}
          startQueuedTurn={() => {}}
          coachThreadId=""
          deleteQueueItem={{ mutate: () => {} }}
          messages={listMessages}
          respondApproval={() => {}}
          endRef={endRef}
          coachEffort=""
          track="ja"
        />
      </QueryClientProvider>
    );
  }); };
  await renderList();
  const text = doc.body.textContent ?? '';
  expect(text).toContain('由 AI 生成');
  expect(text.includes('via')).toBe(false);
  expect(BANNED.some((word) => text.includes(word))).toBe(false);
  // 旧自维护列表的控件不再出现
  expect(text).not.toContain('回到最新');

  // 通用列表接管视口与贴底：宿主只提供底部哨兵，不再自建滚动容器
  const viewport = doc.querySelector('[data-testid="chat-viewport"]');
  expect(viewport).not.toBeNull();
  expect(viewport!.contains(endRef.current)).toBe(true);
  // 「回到底部」由 assistant-ui 提供，禁用态随离底状态切换（滚动行为本身由 chat-ui 自测覆盖）
  expect(text).toContain('回到底部');
  client.clear();
});

it('首轮拿到会话 ID 和刷新历史不覆盖正在生成或已中断的回复', async () => {
  await freshDom();
  const { useCoachMessages } = await import('../use-coach-boot.js');
  const { AGENT_QUERY_KEYS } = await import('../../../queries/useAgentQueries.js');
  const client = makeClient();
  const holder: { current?: ReturnType<typeof useCoachMessages> } = {};
  function Harness({ threadId }: { threadId: string }) {
    holder.current = useCoachMessages('ja', threadId);
    return null;
  }
  const render = async (threadId: string) => {
    await act(async () => { dom!.root.render(<QueryClientProvider client={client}><Harness threadId={threadId} /></QueryClientProvider>); });
  };
  try {
    await render('');
    for (const streaming of [true, false]) {
      const text = streaming ? '正在生成' : '本轮已中断。';
      await act(async () => { holder.current!.setMessages([{ id: 'local', role: 'assistant', text, streaming }]); });
      await render('history');
      await act(async () => {
        client.setQueryData([...AGENT_QUERY_KEYS.SESSION_ITEMS, 'history'],
          [{ type: 'assistant_message', turnId: 'old', text: '历史旧结果' }]);
      });
      expect(holder.current!.restoring).toBe(false);
      expect(holder.current!.messages[0]?.text).toBe(text);
    }
  } finally {
    await act(async () => { dom!.root.render(null); });
    client.clear();
  }
});

it('自由导师切回缓存过的语种可恢复历史，读取失败可重试，空记录不冒充问候', async () => {
  await freshDom();
  mockInfra();
  mock.module('../../../hooks/useAgentGateway.js', () => ({
    useAgentGateway: () => ({ isConnected: false, sendTurnStream: () => false, interruptTurn: () => {}, connect: () => {} }),
  }));
  const { AgentChatPanel } = await import('../../AgentChatPanel.js');
  const { usePreferencesStore } = await import('../../../stores/usePreferencesStore.js');
  const { useUserProfileStore } = await import('../../../stores/useUserProfileStore.js');
  const doc = dom!.dom.window.document;
  const profile = useUserProfileStore.getState().profile;
  const scopes = usePreferencesStore.getState().coachScopes;
  const originalFetch = globalThis.fetch;
  const client = makeClient();
  const fetched: string[] = [];
  const recordedAt = Date.UTC(2026, 10, 2, 13, 47, 22, 307);
  let response: (signal?: AbortSignal | null) => Response | Promise<Response> = () => Response.json({
    items: [
      { turnId: 'question', type: 'user_message', text: '过去的提问', createdAt: recordedAt },
      { turnId: 'one', type: 'assistant_message', text: '只在英语显示的记录', createdAt: recordedAt },
    ],
  });
  globalThis.fetch = Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).includes('/items?')) {
      fetched.push(String(url));
      return response(init?.signal);
    }
    return Response.json({ available: false, runtimes: [] });
  }, { preconnect: originalFetch.preconnect });
  const flush = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
  };
  const select = async (targetLanguage: 'ja' | 'en') => {
    await act(async () => { useUserProfileStore.setState({ profile: { ...profile, targetLanguage } }); });
    await flush();
  };
  const retry = async () => {
    const button = doc.querySelector<HTMLButtonElement>('[role=alert] button');
    expect(button?.textContent).toContain('重新读取');
    await act(async () => { button?.click(); });
    await flush();
  };
  try {
    usePreferencesStore.getState().setCoachScope('en', { threadId: 'english' });
    usePreferencesStore.getState().setCoachScope('ja', { threadId: '' });
    await select('en');
    await act(async () => { dom!.root.render(<QueryClientProvider client={client}><AgentChatPanel /></QueryClientProvider>); });
    await flush();
    expect(doc.body.textContent).toContain('只在英语显示的记录');
    expect(doc.body.textContent).toContain(new Date(recordedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    await select('ja');
    expect(doc.body.textContent).not.toContain('只在英语显示的记录');
    expect(doc.body.textContent).not.toContain('正在恢复');
    await select('en');
    expect(doc.body.textContent).toContain('只在英语显示的记录');
    expect(doc.body.textContent).not.toContain('正在恢复');
    await select('ja');
    response = () => new Response(null, { status: 502 });
    await select('en');
    expect(doc.body.textContent).toContain('无法读取');
    expect(doc.body.textContent).not.toContain('只在英语显示的记录');
    response = () => Response.json({ items: [{ text: '损坏' }] });
    await retry();
    expect(doc.body.textContent).toContain('无法读取');
    response = () => Response.json({ items: [] });
    await retry();
    expect(doc.body.textContent).toContain('没有可显示的消息');
    await select('ja');
    const late = Promise.withResolvers<Response>();
    const reads: AbortSignal[] = [];
    response = signal => {
      if (signal) reads.push(signal);
      return late.promise;
    };
    await select('en');
    expect(doc.body.textContent).toContain('正在恢复');
    await act(async () => { doc.querySelector<HTMLButtonElement>('button[aria-label="新对话"]')?.click(); });
    expect(reads[0]?.aborted).toBe(true);
    late.resolve(Response.json({ items: [{ turnId: 'late', type: 'assistant_message', text: '迟到的历史' }] }));
    await flush();
    expect(doc.body.textContent).not.toContain('迟到的历史');
    expect(doc.body.textContent).not.toContain('正在恢复');
    expect(usePreferencesStore.getState().coachScopes['en']?.threadId).toBe('');
    expect(fetched.length).toBe(6);
    expect(fetched.every(url => url.includes('/english/items?'))).toBe(true);
  } finally {
    await act(async () => { dom!.root.render(null); });
    await client.cancelQueries();
    client.clear();
    useUserProfileStore.setState({ profile });
    usePreferencesStore.setState({ coachScopes: scopes });
    globalThis.fetch = originalFetch;
  }
});

it('本机连接和所选模型配置分开显示，未确认的偏好不冒充默认模型', async () => {
  await freshDom();
  mockInfra();
  mock.module('../../../hooks/useAgentGateway.js', () => ({
    useAgentGateway: () => ({ isConnected: true, sendTurnStream: () => false, interruptTurn: () => {}, connect: () => {} }),
  }));
  const { AgentChatPanel } = await import('../../AgentChatPanel.js');
  const { usePreferencesStore: prefs } = await import('../../../stores/usePreferencesStore.js');
  const { useUserProfileStore } = await import('../../../stores/useUserProfileStore.js');
  const { AGENT_QUERY_KEYS: keys } = await import('../../../queries/useAgentQueries.js');
  const state = prefs.getState();
  const language = useUserProfileStore.getState().profile.targetLanguage;
  const doc = dom!.dom.window.document;
  const originalFetch = globalThis.fetch;
  const client = makeClient();
  const runtime = (configured: boolean | null) => ({
    id: 'codex-native', label: 'ChatGPT', hint: '', configured, capabilities: { supportsHistory: true },
  });
  const other = { id: 'opencode', label: 'OpenCode', hint: '', configured: true, capabilities: { supportsHistory: false } };
  globalThis.fetch = Object.assign(async (url: RequestInfo | URL) => {
    const path = String(url);
    if (path.endsWith('/runtimes')) return Response.json({ runtimes: [runtime(false), other] });
    if (path.includes('/options')) return Response.json({ models: [], efforts: [], error: '暂时无法读取模型。' });
    return Response.json({ available: true, sessions: [], items: [] });
  }, { preconnect: originalFetch.preconnect });
  const flush = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  };
  try {
    prefs.setState({ agentRuntimeId: 'opencode' });
    state.setCoachScope(language, { runtimeId: 'codex-native', modelId: 'gpt-6-luna', threadId: '' });
    await act(async () => { dom!.root.render(<QueryClientProvider client={client}><AgentChatPanel /></QueryClientProvider>); });
    await flush();
    expect(doc.body.textContent).not.toContain('助手就绪');
    expect(doc.body.textContent).toContain('未检测到配置');
    expect(doc.body.textContent).not.toContain('无历史面板');
    expect(doc.body.textContent).not.toContain('OpenCode');
    expect(doc.querySelector('[aria-label="选择模型"]')?.textContent).toContain('gpt-6-luna');
    expect(doc.body.textContent).not.toContain('可继续文字对话');
    for (const configured of [null, true]) {
      await act(async () => { client.setQueryData(keys.RUNTIMES, [runtime(configured), other]); });
      await flush();
      expect(doc.body.textContent).toContain(configured ? '已检测到配置' : '配置待确认');
      expect(doc.body.textContent).not.toContain('助手就绪');
    }
  } finally {
    await act(async () => { dom!.root.render(null); });
    await client.cancelQueries();
    client.clear();
    prefs.setState({ coachScopes: state.coachScopes, agentRuntimeId: state.agentRuntimeId });
    globalThis.fetch = originalFetch;
  }
});

it('会话历史将桌面台账的毫秒时间显示为本地日期，缺失时间时保留短编号', async () => {
  const { root, dom } = await freshDom();
  mockInfra();
  const { ChatHistoryPopover } = await import('../ChatHistoryPopover.js');
  const updatedAt = Date.UTC(2026, 11, 28, 3, 14, 19, 907);
  const session = {
    id: 'current-session',
    name: '最近的提问',
    preview: '',
    createdAt: updatedAt - 90_000,
    updatedAt,
    ephemeral: false,
  };
  const noop = () => {};
  await act(async () => {
    root.render(
      <ChatHistoryPopover
        historyOpen
        sessions={[session, { ...session, id: 'no-clock-entry', updatedAt: 0, name: '旧提问' }]}
        coachThreadId={session.id}
        coachPersistThread
        setHistoryOpen={noop}
        refetchThreads={noop}
        startNewChat={noop}
        openSession={noop}
        setCoachPersistThread={noop}
        archiveThread={{ mutate: noop }}
      />,
    );
  });
  const menu = dom.window.document.querySelector('[data-slot="chat-history-menu"]');
  expect(menu?.textContent).toContain('最近的提问');
  expect(menu?.textContent).toContain(new Date(updatedAt).toLocaleString());
  expect(menu?.textContent).toContain('no-clock');
});

it('词汇导师卸载后保留进行中的回合，另一单词不能接管', async () => {
  await freshDom();
  const requests: any[] = [];
  const stops: string[] = [];
  mock.module('../../../hooks/useAgentGateway.js', () => ({
    useAgentGateway: () => ({
      isConnected: true,
      sendTurnStream: (opts: any) => { requests.push(opts); return true; },
      interruptTurn: (lane: string) => stops.push(lane),
    }),
  }));
  const { useWordTutor } = await import('../../../hooks/useWordTutor.js');
  let tutor!: ReturnType<typeof useWordTutor>;
  function View({ word }: { word: string }) {
    tutor = useWordTutor({ word: '同形词', reading: '', meaning: '', usage: '' }, { textbookVocabularyId: word });
    return null;
  }
  const show = (word: string) => act(async () => { dom!.root.render(<View word={word} />); });
  await show('one');
  await act(async () => { tutor.send('给我例句'); });
  await act(async () => { dom!.root.render(null); });
  requests[0].onDelta('第一句', '第一句');
  await show('two');
  expect(tutor.messages).toEqual([]);
  tutor.stop();
  expect(stops).toEqual([]);
  await show('one');
  expect(tutor.isTyping).toBeTrue();
  expect(tutor.messages.at(-1)?.text).toBe('第一句');
  await act(async () => { requests[0].onComplete({ status: 'COMPLETED', finalOutput: '完整例句' }); });
  expect(tutor.isTyping).toBeFalse();
  expect(tutor.messages.at(-1)?.text).toBe('完整例句');
  expect(requests).toHaveLength(1);
});

it('打开导师不改写运行时默认或尚未确认的思考偏好', async () => {
  await freshDom();
  mockInfra();
  mock.module('../../../hooks/useAgentGateway.js', () => ({
    useAgentGateway: () => ({ isConnected: false, sendTurnStream: () => false, interruptTurn: () => {}, connect: () => {} }),
  }));
  const { AgentChatPanel } = await import('../../AgentChatPanel.js');
  const { usePreferencesStore, coachScopeOf } = await import('../../../stores/usePreferencesStore.js');
  const { useUserProfileStore } = await import('../../../stores/useUserProfileStore.js');
  // 聊天参数按语言作用域存；测试必须写同一层，不能写旧的全局字段
  const language = useUserProfileStore.getState().profile.targetLanguage;
  const before = coachScopeOf(usePreferencesStore.getState(), language).effort;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ available: false, runtimes: [] }), { preconnect: originalFetch.preconnect });
  const client = makeClient();
  try {
    usePreferencesStore.getState().setCoachScope(language, { effort: '' });
    await act(async () => { dom!.root.render(<QueryClientProvider client={client}><AgentChatPanel /></QueryClientProvider>); });
    expect(coachScopeOf(usePreferencesStore.getState(), language).effort).toBe('');
    await act(async () => { usePreferencesStore.getState().setCoachScope(language, { effort: 'custom-depth' }); });
    expect(coachScopeOf(usePreferencesStore.getState(), language).effort).toBe('custom-depth');
    const settings = dom!.dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="会话设置"]');
    await act(async () => { settings?.click(); });
    expect(dom!.dom.window.document.body.textContent).toContain('custom-depth（待确认）');
  } finally {
    await act(async () => { dom!.root.render(null); });
    await client.cancelQueries();
    client.clear();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    usePreferencesStore.getState().setCoachScope(language, { effort: before });
    globalThis.fetch = originalFetch;
  }
});

}
