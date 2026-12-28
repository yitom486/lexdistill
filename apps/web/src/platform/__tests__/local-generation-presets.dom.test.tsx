import { DesktopPresetAdjustmentSchema, DesktopPresetResolutionSchema } from '@lexdistill/protocol';
import { listPresets, resolvePreset } from '../../../../gateway/src/modules/question-generation/presets.js';
import { suggestPreset } from '../../../../gateway/src/modules/question-generation/suggest.js';
import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('断网可预览题量，建议需确认，错误预算不可启动任务', async () => {
  if (process.env['LEX_PRESETS_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_PRESETS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  const http: URL[] = [];
  const calls: string[] = [];
  let badOwner = true;
  let staleBudget = false;
  let wrongModel = true;
  const audio = {providerId:'test',modelId:'voice',maleVoice:'m',femaleVoice:'f',narratorVoice:'m',speed:1,timeoutMs:60000};
  const invoke = async (name:string, args:{language?:'en'|'ja'|'ko'; input?:unknown; request?:unknown} = {}) => {
    const language = args.language ?? 'en';
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(language);
    if (name === 'local_review_page') return {cards:[],total:0,dueCount:0,nextDueAtMs:null};
    if (name === 'local_generation') return {userId,language,request:args.request,data:[]};
    if (name === 'local_generation_presets') return listPresets();
    calls.push(name);
    if (name === 'local_generation_suggestion') {
      expect(args).toEqual({language});
      return {userId:badOwner ? 'other' : userId, data:suggestPreset({
        requestedLanguage:language,profileLanguage:'ja',textbookCount:2,unresolvedMistakeSkillIds:['en.listening.news'],
      })};
    }
    if (name === 'local_generation_budget') {
      const input = DesktopPresetAdjustmentSchema.parse(args.input);
      const plan = resolvePreset({...input,language,targetLevel:'A1',modelId:'unused',audio});
      return {presetId:input.presetId,presetVersion:staleBudget ? 'old' : plan.presetVersion,
        blueprint:plan.blueprint,budgetNote:plan.budgetNote,maxAudio:plan.config.maxAudio,maxAudioAttempts:plan.config.maxAudioAttempts};
    }
    if (name === 'local_resolve_generation_preset') {
      const input = DesktopPresetResolutionSchema.parse(args.input);
      const resolved = resolvePreset(input);
      if (wrongModel) resolved.config.modelId = 'other-model';
      return resolved;
    }
    throw new Error(name);
  };
  const wait = async (text: string) => {
    for (let i = 0; i < 120 && !doc.body.textContent?.includes(text); i++) await act(async () => { await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  const click = async (text: string, selector = 'button') => {
    const button = Array.from(doc.querySelectorAll<HTMLButtonElement>(selector)).find(b => b.textContent?.startsWith(text));
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  const edit = async (label:string, value:string) => {
    const field = doc.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    const win = dom.dom.window;
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value')!.set!.call(field,value);
      field.dispatchEvent(new win.Event('input',{bubbles:true}));
    });
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(async (input:Parameters<typeof fetch>[0], init?:RequestInit) => {
      const url = new URL(String(input),'http://localhost');
      http.push(url);
      if (url.pathname.endsWith('/options')) return Response.json({models:[{value:'model',label:'Test Model'}],efforts:[]});
      if (url.pathname.endsWith('/runtimes')) return Response.json({runtimes:[]});
      if (url.pathname === '/api/generation/tasks') {
        expect(JSON.parse(String(init?.body))).toMatchObject({userId,config:{language:'en',modelId:'model',maxAudio:3,maxAudioAttempts:9}});
        const {sessionId,turnId} = JSON.parse(String(init?.body));
        return Response.json({taskId:'new',binding:{userId,sessionId,turnId,taskId:'new'}});
      }
      if (url.pathname.endsWith('/run')) return Response.json({accepted:true,taskId:'new'},{status:202});
      throw new Error(url.pathname);
    }, {preconnect:original.preconnect});
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui:React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await wait('这个语种还没有卡片');
    await click('出题历史');
    await wait('预览出题预算');
    await click('预览出题预算');
    await wait('重新读取建议');
    await wait('最多新生成 8 题');
    expect(doc.body.textContent).not.toContain('应用建议');
    badOwner = false;
    await click('重新读取建议');
    await wait('预设听力专项');
    expect(doc.body.textContent).toContain('最多新生成 8 题');
    await click('应用建议');
    await wait('最多新生成 4 题');
    await wait('最多尝试合成 12 次');
    await edit('听力 DIALOGUE','3');
    await wait('Listening mode counts');
    expect(doc.body.textContent).not.toContain('最多尝试合成 12 次');
    staleBudget = true;
    await edit('题量 LISTENING','5');
    await wait('预算与当前选择不符');
    staleBudget = false;
    await click('重新校验');
    await wait('最多尝试合成 15 次');
    await edit('题量 GRAMMAR','3');
    await edit('题量 LISTENING','0');
    await wait('本次无需合成音频');
    expect(doc.body.textContent).toContain('最多新生成 3 题');
    expect(doc.body.textContent).not.toContain('对话、短文、新闻听力各段');
    expect(doc.body.textContent).toContain('已自定义题量');
    expect(doc.querySelector<HTMLInputElement>('input[aria-label="听力 NEWS"]')?.disabled).toBe(true);
    await click('日语');
    await wait('JLPT N3');
    await click('出题历史');
    await wait('预览出题预算');
    await click('预览出题预算');
    await wait('预设综合练习');
    await wait('最多新生成 8 题');
    expect(doc.body.textContent).not.toContain('预设听力专项');
    expect(doc.body.textContent).not.toContain('开始出题');
    expect(calls).not.toContain('local_resolve_generation_preset');
    expect(http).toHaveLength(0);

    onlineManager.setOnline(true);
    const { TaskSetupPanel } = await import('../../components/generation/TaskSetupPanel.js');
    const { useTtsStore } = await import('../../stores/useTtsStore.js');
    useTtsStore.setState({preferredService:'test',modelId:'voice',voiceIdMale:'m',voiceIdFemale:'f',rate:1});
    let started = '';
    await render(<TaskSetupPanel userId={userId} track="en" onStarted={id => { started = id; }} />);
    await wait('最多尝试合成 9 次');
    await wait('Test Model');
    await edit('听力 NEWS','2');
    await wait('Listening mode counts');
    expect(doc.querySelector<HTMLButtonElement>('button[aria-label="开始出题"]')?.disabled).toBe(true);
    await edit('听力 NEWS','1');
    await wait('最多尝试合成 9 次');
    await click('开始出题');
    await wait('预算与当前选择不符');
    expect(http.every(url => url.pathname.startsWith('/api/agent/runtimes'))).toBe(true);
    wrongModel = false;
    await click('开始出题');
    for (let i=0; !started && i<100; i++) await act(async () => { await Bun.sleep(10); });
    expect(started).toBe('new');
    expect(http.filter(url=>url.pathname.startsWith('/api/generation')).map(u=>u.pathname))
      .toEqual(['/api/generation/tasks', '/api/generation/tasks/student_web_01/new/run']);
  } finally {
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    await act(async () => dom.root.render(null));
    dom.teardown();
    client.clear();
  }
}, 15000);
