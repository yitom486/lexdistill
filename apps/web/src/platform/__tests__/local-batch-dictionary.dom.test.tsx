import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { PITCH_LEXICON } from '../../../../../packages/storage-sqlite/src/seeds/pitch-seed.js';

it('批量加卡和音高查询在离线桌面校验回执，浏览器保留 HTTP', async () => {
  if (process.env['LEX_BATCH_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_BATCH_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requests: unknown[] = [];
  const http: string[] = [];
  const receipt = { userId, language: 'ja', ids: ['a', 'b'] };
  let result: unknown = receipt;
  let pitch: unknown = { query: '', pitchEntries: PITCH_LEXICON };
  const invoke = async (name: string, args: unknown) => {
    if (name === 'local_pitch_lexicon') return pitch;
    if (name === 'local_add_cards') { requests.push(args); return result; }
    throw new Error(name);
  };
  const wait = async (text: string) => {
    for (let i=0; i<100 && !dom.dom.window.document.body.textContent?.includes(text); i++) {
      await act(async () => { await Bun.sleep(10); });
    }
    expect(dom.dom.window.document.body.textContent).toContain(text);
  };
  const save = () => act(async () => { dom.dom.window.document.querySelector('button')!.click(); });
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async (url) => {
      http.push(url instanceof Request ? url.url : String(url));
      return Response.json({ pitchEntries: PITCH_LEXICON, success: true, count: 2 });
    }) as typeof fetch;
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    const { useUserProfileStore } = await import('../../stores/useUserProfileStore.js');
    useUserProfileStore.setState({profile:{...useUserProfileStore.getState().profile,userId,targetLanguage:'en'}});
    const { useAddCardsMutation, vocabToStudyCard } = await import('../../queries/cards-mistakes-questions.js');
    const { usePitchLexiconQuery } = await import('../../queries/encountered-terms.js');
    const card = vocabToStudyCard({id:'a',language:'ja',front:'雨',back:'雨水',category:'VOCAB',prompt:'雨です。'});
    function Harness({query}:{query:string}) {
      const add = useAddCardsMutation();
      const words = usePitchLexiconQuery(query);
      return <button onClick={() => add.mutate([card,{...card,id:'b',type:'CONFUSION'}])}>
        {words.error?.message ?? ('词数' + words.data?.length)}
        {add.error?.message ?? (add.data && '已保存' + add.data.length)}
      </button>;
    }
    const render = (query:string) => act(async () => dom.root.render(
      <QueryClientProvider client={client}><Harness query={query} /></QueryClientProvider>));
    await render('');
    await wait('词数' + PITCH_LEXICON.length);
    const queue = ['desktop','local-review','ja'];
    client.setQueryData(queue, []);
    for (const bad of [{userId:'other'}, { language:'en' }, {ids:['a']}, {ids:['a','a']}, {ids:['b','a']}]) {
      result = {...receipt,...bad};
      await save();
      await wait('加卡回执');
      expect(client.getQueryState(queue)?.isInvalidated).toBe(false);
    }
    result = receipt;
    await save();
    await wait('已保存2');
    expect(client.getQueryState(queue)?.isInvalidated).toBe(true);
    expect(requests).toHaveLength(6);
    expect(requests[0]).toEqual({ language:'ja', cards:['VOCABULARY','CONFUSION_PAIR'].map((type,i)=>({
      id:i?'b':'a',type,front:'雨',back:'雨水',partOfSpeech:'生词',examples:[{text:'雨です。'}],tags:['教材生词'],
    })) });
    pitch = {query:'other',pitchEntries:[]};
    await render('雨');
    await wait('声调基准词表返回格式异常');
    pitch = {query:'ame',pitchEntries:[{...PITCH_LEXICON[0],pitchPattern:['bad']}]};
    await render('ame');
    await wait('声调基准词表返回格式异常');
    expect(http).toEqual([]);
    await act(async () => dom.root.render(null));
    Reflect.deleteProperty(dom.dom.window,'__TAURI__');
    onlineManager.setOnline(true);
    await render('');
    await wait('词数' + PITCH_LEXICON.length);
    await save();
    await wait('已保存2');
    expect(http.some(url => url.includes('/api/curriculum/pitch'))).toBe(true);
    expect(http.some(url => url.includes('/api/cards/student_web_01'))).toBe(true);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
},20000);
