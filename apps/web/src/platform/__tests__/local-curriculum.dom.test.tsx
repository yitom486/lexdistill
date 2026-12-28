import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线课程校验档案与语种，打卡后重新读取，切换语言隔离课程', async () => {
  if (process.env['LEX_CURRICULUM_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_CURRICULUM_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  const kana = { id: 'kana_a', type: 'SEION', hiragana: 'あ', katakana: 'ア', romaji: 'a', row: 'あ行', col: 'あ段', audioText: 'あ', sortOrder: 1 };
  const lesson = { skillId: 'jp.topic', language: 'ja', title: '助词 は', summary: '标记主题', minLevel: 'NOVICE', sortOrder: 1, sections: [{heading:'用法',body:['介绍话题']}], examples: [], pitfall: '' };
  const completedAt = '2026-12-20T00:00:00.000Z';
  let writes = 0;
  let reads = 0;
  let queues = 0;
  const http: string[] = [];
  const submissions: unknown[] = [];
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') return progressFixture(args['language'] === 'ko' ? 'ko' : 'ja');
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_curriculum_kana') return [{ ...kana, learningGuide: { broken: true } }];
    if (name === 'local_curriculum_hangul') return [{id:'giyeok',type:'CONSONANT',jamo:'ㄱ',name:'기역',romanization:'g',row:'자음',col:'软腭音',audioText:'가',sortOrder:1}];
    if (name === 'local_kana_queue') return { userId: ++queues === 1 ? 'another' : userId, request: args['request'], items: [kana] };
    if (name === 'local_drill_words') {
      const ja = JSON.stringify(args).includes('"ja"');
      const data = { id:'word_1', sourceLabel:'test', entryId:ja ? 'hir' : 'kor', meanings:[ja ? '水' : '学校'] };
      return { userId, language: ja ? 'ja' : 'ko', items:[ja ?
        { ...data, headword:'水', kana:'みず', audioText:'みず' } : { ...data, korean:'학교', audioText:'학교' }] };
    }
    if (name === 'local_record_drill') {
      submissions.push(args);
      const ja = submissions.length <= 3;
      return { userId: submissions.length === 1 || submissions.length === 4 ? 'foreign' : userId,
        language: ja ? 'ja' : 'ko', success:true, answer:args['answer'], proficiency:1 };
    }
    if (name === 'local_lessons') {
      reads++;
      expect(args).toEqual({ language: 'ja' });
      return { userId, language:'ja', data:[{ ...lesson, completed:writes === 2, ...(writes === 2 && {completedAt}) }] };
    }
    if (name === 'local_complete_lesson') {
      expect(args).toEqual({language:'ja', skillId:lesson.skillId});
      return { userId, language: ++writes === 1 ? 'ko' : 'ja', data:{ skillId: lesson.skillId, completedAt } };
    }
    return false;
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 140 && !test(); i++) await act(async () => { await Bun.sleep(12); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (text: string) => wait(() => !!doc.body.textContent?.includes(text));
  const click = async (text: string) => {
    const b = [...doc.querySelectorAll('button')].find(el => el.textContent?.trim().startsWith(text));
    expect(b, text).toBeDefined();
    await act(async () => b!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0]) => {
      http.push(String(url));
      throw new Error('离线课程不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await see('这个语种还没有卡片');
    await click('本地课程');
    await see('假名队列回执');
    await click('重试队列');
    await see('あ');
    await click('假名自测');
    await see('看假名');
    expect(doc.body.textContent).not.toContain('假名表');
    await click('a');
    await see('成绩回执');
    await click('a');
    await see('下一题');
    expect(submissions[0]).toEqual(submissions[1]);
    expect(submissions[0]).toMatchObject({ answer:{ itemId:'kana_a', scriptType:'HIRAGANA', isCorrect:true } });
    await click('结束自测');
    await click('单词自测');
    await see('みず');
    await click('记住了');
    await click('水');
    await see('下一词');
    expect(submissions[2]).toMatchObject({ answer:{ itemId:'hir', scriptType:'HIRAGANA', isCorrect:true } });
    await click('结束自测');
    await click('语法讲义');
    await see('助词 は');
    await click('助词 は');
    await see('介绍话题');
    expect(doc.body.textContent).not.toContain('课内小测');
    await click('学完了');
    await see('打卡回执');
    const before = reads;
    await click('学完了');
    await see('已学完');
    expect(reads).toBeGreaterThan(before);
    expect(writes).toBe(2);
    await act(async () => { (await import('../../stores/useLessonStore.js')).useLessonStore.getState().closeLesson(); });
    await wait(() => !doc.querySelector('[role=dialog]'));
    const ko=doc.querySelector<HTMLElement>('[role=tab][data-value="ko"]') ?? [...doc.querySelectorAll<HTMLElement>('[role=tab]')].find(el=>el.textContent==='韩语');
    await act(async () => ko!.click());
    await see('TOPIK');
    await click('本地课程');
    await see('기역');
    expect(doc.body.textContent).not.toContain('あ');
    await click('韩文字母自测');
    await see('看字母选罗马字');
    expect(doc.body.textContent).not.toContain('韩文字母表');
    await wait(() => [...doc.querySelectorAll('button')].some(el => el.textContent?.trim() === 'g'));
    await click('g');
    await see('重试保存');
    await click('重试保存');
    await wait(() => submissions.length === 5 && !doc.body.textContent?.includes('重试保存'));
    expect(submissions[3]).toEqual(submissions[4]);
    expect(submissions[3]).toMatchObject({ answer:{ itemId:'giyeok', scriptType:'CONSONANT', isCorrect:true } });
    await click('结束自测');
    await click('单词自测');
    await see('학교');
    await see('看单词选释义');
    await click('学校');
    await wait(() => submissions.length === 6);
    expect(submissions[5]).toMatchObject({ answer:{ itemId:'kor', scriptType:'COMPOUND', isCorrect:true } });
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
