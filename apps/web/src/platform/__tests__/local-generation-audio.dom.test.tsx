import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, notifyManager, onlineManager } from '@tanstack/react-query';
import { progressFixture } from './progress-fixture.js';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('断网听力只播本卷音频，遮罩、停止、切题、错误和迟到回执均不泄漏', async () => {
  if (process.env['LEX_AUDIO_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_AUDIO_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const userId = 'student_web_01';
  const taskId = 'saved';
  const paperId = 'paper';
  const status = { status:'COMPLETED', expiresAt:'2026-12-25T00:00:00.000Z', isExpired:true };
  const summary = { ...status, taskId, language:'en', targetLevel:'B1', usedQuestions:2, usedPapers:1, paperCount:1 };
  const audio = [
    { materialId:'first', mimeType:'audio/l16;codec=pcm;rate=16000', byteLength:6 },
    { materialId:'second', mimeType:'audio/wav', byteLength:48 },
  ];
  const task = { ...status, binding:{userId,taskId,sessionId:'s',turnId:'t'}, config:{
    language:'en',targetLevel:'B1',modelId:'test',promptVersion:'v1',categoryLimits:{LISTENING:2},maxQuestions:2,
    allowedAnswerTypes:['FILL_BLANK'],maxDifficultyTier:3,maxAudio:2,maxAudioAttempts:6,maxPapers:1,maxPaperItems:2,textbookScopes:[],
    audio:{providerId:'test',modelId:'test',maleVoice:'m',femaleVoice:'f',narratorVoice:'n',speed:1,timeoutMs:1000},
  },blueprint:null,objective:null,runLimits:{maxModelRounds:20,maxRepairAttempts:5,maxDurationMs:120000},
    usage:{usedQuestions:2,usedAudio:2,usedAudioAttempts:2,usedPapers:1},audio,
    papers:[{paperId,title:'听力回放',questionIds:['q1','q2']}]};
  const items = audio.map(({materialId}, i) => ({
    id:'q'+(i+1),language:'en',category:'LISTENING',targetLevel:'B1',difficultyTier:2,prompt:'Question '+(i+1),
    skillIds:['en.listening'],materialId,material:{type:'LISTENING',title:materialId,mode:'PASSAGE',withTranscript:false},
    answer:{type:'FILL_BLANK'},
  }));
  const attempt = {paperId,title:'听力回放',items};
  const review = {...attempt,items:items.map((q,i) => i ? {id:q.id,reviewed:false,question:q} : {
    id:q.id,reviewed:true,question:{...q,material:{type:'LISTENING',title:'first',mode:'PASSAGE',
      turns:[{speaker:'NARRATOR',text:'private transcript'}]},answer:{...q.answer,acceptedAnswers:['blue']},
      explanation:'颜色',difficultyReason:'easy',citations:[],levelSource:'AI_ESTIMATE',modelId:'test',promptVersion:'v1'},
  })};
  const calls: unknown[] = [];
  const records: Array<{durationMs:number}> = [];
  let response: 'normal'|'short'|'late' = 'normal';
  let finish: () => void = () => { throw new Error('没有挂起的回放'); };
  const invoke = async (name:string, args:{language:string;entry:{durationMs:number};request:{kind?:string;view?:string;materialId?:string}}) => {
    const {language,request} = args;
    if (name === 'local_learning_progress') return progressFixture('en');
    if (name === 'local_record_activity') {
      records.push(args.entry);
      return { ...progressFixture('en').dailyTask, listeningMinutes:args.entry.durationMs / 60_000 };
    }
    if (name === 'local_generation_audio') {
      calls.push(args);
      const bytes = new ArrayBuffer(request.materialId === 'first' ? 6 : 48);
      if (response === 'short') return new ArrayBuffer(2);
      if (response === 'late') await new Promise<void>(resolve => { finish = resolve; });
      return bytes;
    }
    if (name !== 'local_generation') throw new Error(name);
    const data = request.kind === 'list' ? [summary] : request.kind === 'task' ? task
      : request.kind === 'submissions' ? [] : request.view === 'review' ? review : attempt;
    return {userId,language,request,data};
  };
  const original = {fetch:globalThis.fetch, audio:globalThis.Audio, create:URL.createObjectURL,
    revoke:URL.revokeObjectURL, online:onlineManager.isOnline()};
  let http = 0;
  const blobs: Blob[] = [];
  const revoked: string[] = [];
  const players: Player[] = [];
  let refusePlay = false;
  class Player {
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    paused = false;
    async play() {
      if (refusePlay) throw new DOMException('Decoder rejected format','NotSupportedError');
      players.push(this);
    }
    pause() { this.paused = true; }
    removeAttribute() {}
    load() {}
  }
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 120 && !ready(); i++) await act(async () => { await Bun.sleep(10); });
    expect(ready()).toBe(true);
  };
  const click = async (label:string, index=0) => {
    const find = () => Array.from(doc.querySelectorAll('button')).filter(b => b.textContent?.startsWith(label))[index];
    await wait(() => !!find());
    await act(async () => find()!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(async () => { http++; throw new Error('unexpected HTTP'); }, {preconnect:original.fetch.preconnect});
    Reflect.set(globalThis,'Audio',Player);
    URL.createObjectURL = blob => { if (!(blob instanceof Blob)) throw new Error('expected blob'); blobs.push(blob); return 'blob:'+blobs.length; };
    URL.revokeObjectURL = url => { revoked.push(String(url)); };
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    const {default: LocalGeneration} = await import('../../components/review/LocalGeneration.js');
    const {usePreferencesStore} = await import('../../stores/usePreferencesStore.js');
    usePreferencesStore.setState({maskTextEnabled:true});
    const render = (open:boolean) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{open && <LocalGeneration userId={userId} language="en" />}</QueryClientProvider>));
    await render(true);
    await click('B1 · 已完成');
    await click('听力回放');
    await wait(() => doc.body.textContent?.includes('Question 1') === true);
    expect(doc.body.textContent).toContain('播放听力');
    expect(calls).toHaveLength(0);
    await click('播放听力');
    await wait(() => players.length === 1);
    expect(calls).toEqual([{request:{language:'en',taskId,paperId,...audio[0]}}]);
    expect(blobs[0]?.size).toBe(50);
    expect(new DataView(await blobs[0]!.arrayBuffer()).getUint32(24,true)).toBe(16000);
    expect(doc.body.textContent).not.toContain('private transcript');
    const oldEnd = players[0]?.onended;
    await click('播放听力');
    await wait(() => players.length === 2);
    expect(blobs[1]?.size).toBe(48);
    expect(players[0]?.paused).toBe(true);
    expect(players[0]?.onended).toBeNull();
    expect(revoked).toEqual(['blob:1']);
    await act(async () => { oldEnd?.(); });
    expect(players[1]?.paused).toBe(false);
    await click('停止播放');
    expect(revoked).toEqual(['blob:1','blob:2']);
    await click('查看复盘');
    await wait(() => doc.body.textContent?.includes('颜色') === true);
    expect(doc.body.textContent).not.toContain('private transcript');
    await act(async () => usePreferencesStore.setState({maskTextEnabled:false}));
    expect(doc.body.textContent).toContain('private transcript');
    response = 'short';
    await click('播放听力');
    await wait(() => doc.body.textContent?.includes('音频长度') === true);
    expect(players).toHaveLength(2);
    response = 'normal';
    await click('播放听力');
    await wait(() => players.length === 3);
    await act(async () => { players[2]?.onerror?.(); });
    expect(doc.body.textContent).toContain('播放失败');
    await click('播放听力');
    await wait(() => players.length === 4);
    await act(async () => { players[3]?.onended?.(); });
    expect(revoked).toEqual(['blob:1','blob:2','blob:3','blob:4']);
    await click('播放听力');
    await wait(() => players.length === 5);
    await render(false);
    expect(players[4]?.paused).toBe(true);
    expect(revoked).toHaveLength(5);
    await render(true);
    await click('B1 · 已完成');
    await click('听力回放');
    response = 'late';
    await click('播放听力');
    await wait(() => calls.length === 7);
    await render(false);
    await act(async () => { finish(); await Bun.sleep(20); });
    expect(blobs).toHaveLength(5);
    expect(players).toHaveLength(5);
    await render(true);
    await click('B1 · 已完成');
    await click('听力回放');
    response = 'normal';
    refusePlay = true;
    await click('播放听力');
    await wait(() => revoked.length === 6);
    expect(doc.body.textContent).toContain('音频播放失败');
    expect(records).toHaveLength(0);
    refusePlay = false;
    const { useBankAudio } = await import('../../components/generation/useBankAudio.js');
    function Practice() {
      const player = useBankAudio({userId,taskId,paperId,language:'en',audio,reviewOnly:false});
      return <button onClick={() => void player.play('first')}>播放练习音频</button>;
    }
    await act(async () => dom.root.render(<QueryClientProvider client={client}><Practice /></QueryClientProvider>));
    await click('播放练习音频');
    await wait(() => players.length === 6);
    const end = players.at(-1)?.onended;
    await act(async () => { await Bun.sleep(15); end?.(); end?.(); });
    await wait(() => records.length === 1 && client.isMutating() === 0);
    expect(records[0]).toMatchObject({language:'en',kind:'listening',expectedMinutes:0});
    expect(records[0]!.durationMs).toBeGreaterThan(0);
    expect(http).toBe(0);
  } finally {
    await act(async () => dom.root.render(null));
    // React Query batches notifications on the next task, even after the last await.
    await act(async () => { await new Promise<void>(resolve => notifyManager.schedule(resolve)); });
    globalThis.fetch = original.fetch;
    Reflect.set(globalThis,'Audio',original.audio);
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
    onlineManager.setOnline(original.online);
    dom.teardown();
    client.clear();
  }
}, 15000);
