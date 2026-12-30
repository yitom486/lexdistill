import React from 'react';
import { progressFixture } from './progress-fixture.js';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('离线启动、评分失败重读与按语种复习全程不访问 HTTP', async () => {
  if (process.env['LEX_LOCAL_REVIEW_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_LOCAL_REVIEW_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const client = new QueryClient();
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const doc = dom.dom.window.document;
  const calls: string[] = [];
  let japaneseReviews = 4;
  let japaneseQuizzes = 0;
  let englishExtras = 0;
  const entries: unknown[] = [];
  let mismatch = false;
  let malformed = true;
  let grades = 0;
  let saved = false;
  let replaced = false;
  const now = Date.now();
  const fsrs = { state: 'NEW', stability: 0, difficulty: 0, reps: 0, lapses: 0, dueAt: new Date(now).toISOString() };
  const card = { id: 'first', type: 'VOCABULARY', userId: 'student_web_01', language: 'en', front: 'water', back: '水', tags: [], fsrs };
  const invoke = async (name: string, args: { language?: 'ja' | 'en' | 'ko' | null; days?: number; request?: { language: string }; review?: unknown } = {}) => {
    if (name === 'gateway_connection') return null;
    if (name === 'local_learning_progress') {
      const language = args.language ?? 'ja';
      const result = progressFixture(language, language === 'ja' ? japaneseReviews : Number(saved) + englishExtras);
      result.dailyTask.quizzesCount = language === 'ja' ? japaneseQuizzes : 0;
      if (mismatch) result.dailyTask.userId = 'another';
      return result;
    }
    if (name === 'local_activity_history') {
      const lang = args.language!;
      expect(args).toEqual({ language: lang, days: 28 });
      const cards = lang === 'ja' ? japaneseReviews : Number(saved) + englishExtras;
      return Array.from({ length: 28 }, (_, i) => ({
        ...progressFixture(lang, i === 27 ? cards : 0).dailyTask,
        activityDate: new Date(now - (malformed ? 0 : 27 - i) * 86_400_000).toISOString().slice(0, 10),
        quizzesCount: lang === 'ja' && i === 27 ? japaneseQuizzes : 0,
      }));
    }
    if (name === 'local_record_activity') {
      entries.push(args);
      if (entries.length === 1) {
        japaneseQuizzes = 1; // Another window advanced the counter.
        throw '学习日或计数已变化，本次未补记，请核对最新记录。';
      }
      if (entries.length === 2) {
        japaneseQuizzes++;
        return { ...progressFixture('ja', 4).dailyTask, quizzesCount: japaneseQuizzes };
      }
      if (entries.length === 3) return progressFixture('en', 9).dailyTask; // wrong count
      englishExtras++;
      return { ...progressFixture('en', 2).dailyTask, quizzesCount: 0 };
    }
    if (name === 'local_review_page') {
      if (args.request?.language === 'ja') return { total: 0, dueCount: 0, nextDueAtMs: null, cards: [] };
      const show = args.request?.language === 'en' && !saved;
      const active = replaced ? card : { ...card, id: 'other', front: 'rain' };
      return { total: 1, dueCount: show ? 1 : 0, nextDueAtMs: null, cards: show ? [active] : [] };
    }
    if (name === 'local_review_grade') {
      grades++;
      expect(args.review).toEqual({ cardId: card.id, userId: card.userId, rating: 'GOOD', expectedDueAt: fsrs.dueAt, expectedReps: 0 });
      if (grades === 1) throw new Error('保存失败');
      saved = true;
      return { ...fsrs, state: 'LEARNING', reps: 1, dueAt: new Date(now + 600000).toISOString() };
    }
    return false;
  };
  const wait = async (text: string) => {
    for (let i = 0; i < 120 && !doc.body.textContent?.includes(text); i++) await act(async () => { await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  async function click(text: string) {
    const button = Array.from(doc.querySelectorAll('button')).find(b => b.textContent === text);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  }
  async function flipAndRate() {
    await wait('water');
    await act(async () => (doc.querySelector('.fsrs-card-stage') as HTMLElement).click());
    await act(async () => Array.from(doc.querySelectorAll('button')).find(b => b.textContent?.includes('良好'))!.click());
  }
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = (async url => { calls.push(String(url)); return Response.error(); }) as typeof fetch;
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } } });
    const { LocalReview } = await import('../../components/review/LocalReview.js');
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <LocalReview />
    </QueryClientProvider>));
    await wait('今日复习 4 / 8');
    await wait('这个语种还没有卡片');
    expect(doc.body.textContent).toContain('JLPT N3');
    const palette = () => doc.querySelector<HTMLButtonElement>('button[aria-label="外观主题"]')!;
    await act(async () => palette().click());
    await wait('配色方案');
    await click('海湾蓝');
    expect(doc.documentElement.dataset.palette).toBe('ocean');
    await act(async () => palette().click());
    expect(palette().getAttribute('aria-expanded')).toBe('false');
    await act(async () => palette().click());
    await wait('配色方案');
    expect(palette().getAttribute('aria-expanded')).toBe('true');
    await click('松林青');
    await act(async () => palette().click());
    await click('学习历史');
    await wait('学习足迹读取失败');
    malformed = false;
    await click('重试');
    await wait('闪卡 4 / 8');
    await act(async () => doc.querySelector<HTMLButtonElement>('[aria-current="date"]')!.click());
    await wait('复习闪卡 4 张');
    await wait('手动补记已完成的练习');
    const date = new Date(now).toISOString().slice(0, 10);
    const quiz = Array.from(doc.querySelectorAll('button')).find(b => b.textContent === '答题+1')!;
    await act(async () => { quiz.click(); quiz.click(); });
    await wait('本次未补记');
    await wait('今日答题 1 / 5');
    expect(entries).toEqual([{ entry: { language: 'ja', date, kind: 'quizzes', expectedCount: 0 } }]);
    await click('答题+1');
    await wait('今日答题 2 / 5');
    await wait('答题 2 道');
    expect(entries[1]).toEqual({ entry: { language: 'ja', date, kind: 'quizzes', expectedCount: 1 } });
    expect(doc.body.textContent).not.toContain('rain');
    const english = Array.from(doc.querySelectorAll<HTMLElement>('[role="tab"]')).find(b => b.textContent === '英语');
    await act(async () => english!.click());
    await wait('今日复习 0 / 10');
    await wait('rain');
    await click('学习历史');
    await wait('闪卡 0 / 10');
    expect(doc.body.textContent).not.toContain('复习闪卡 4 张');
    expect(doc.querySelector('nav[aria-label="学习导航"]')).toBeTruthy();
    expect(doc.querySelector('.fsrs-card-stage')).toBeNull();
    await click('本地复习');
    await click('查看释义Space');
    await click('学习历史');
    await click('本地复习');
    expect(doc.querySelector('.fsrs-card-face')?.getAttribute('aria-hidden')).toBe('true');
    replaced = true;
    await act(async () => client.invalidateQueries({ queryKey: ['desktop', 'local-review'] }));
    await wait('water');
    expect(doc.querySelector('.fsrs-card-face')?.getAttribute('aria-hidden')).toBe('false');
    await flipAndRate();
    await wait('保存失败');
    await act(async () => Array.from(doc.querySelectorAll('button')).find(b => b.textContent === '重新读取')!.click());
    await flipAndRate();
    await wait('当前没有到期卡片');
    await wait('今日复习 1 / 10');
    await click('学习历史');
    await wait('闪卡 1 / 10');
    await act(async () => doc.querySelector<HTMLButtonElement>('[aria-current="date"]')!.click());
    await click('卡片+1');
    await wait('补记回执不符');
    expect(doc.body.textContent).toContain('今日复习 1 / 10');
    await click('卡片+1');
    await wait('今日复习 2 / 10');
    await wait('复习闪卡 2 张');
    expect(entries[3]).toEqual({ entry: { language: 'en', date, kind: 'cards', expectedCount: 1 } });
    expect(entries).toHaveLength(4);
    const japanese = Array.from(doc.querySelectorAll<HTMLElement>('[role="tab"]')).find(b => b.textContent === '日语');
    await act(async () => japanese!.click());
    await wait('这个语种还没有卡片');
    await wait('今日复习 4 / 8');
    const { useUserProfileStore: users } = await import('../../stores/useUserProfileStore.js');
    const { fetchLanguageProfile, useDesktopProgress } = await import('../../queries/language-profile.js');
    expect(users.getState().profile.targetLanguage).toBe('en');
    await act(async () => users.getState().fetchProfile());
    expect(users.getState().profile.targetLanguage).toBe('ja');
    expect(users.getState().dailyTask.cardsReviewedCount).toBe(4);
    expect((await fetchLanguageProfile(client, card.userId, 'en')).studyGoal).toBe('CET6');
    expect(users.getState().profile.targetLanguage).toBe('ja');
    function FullAppSummary() {
      const progress = useDesktopProgress(card.userId, 'app');
      const count = users(state => state.dailyTask.cardsReviewedCount);
      return <output>{progress.error?.message ?? '已复习 ' + count}</output>;
    }
    japaneseReviews = 5;
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <FullAppSummary />
    </QueryClientProvider>));
    await wait('已复习 5');
    japaneseReviews = 6;
    const { QUERY_KEYS } = await import('../../queries/query-keys.js');
    await act(async () => client.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_TASK }));
    await wait('已复习 6');
    mismatch = true;
    await act(async () => client.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_TASK }));
    await wait('学习档案与今日进度不匹配');
    expect(users.getState().dailyTask.cardsReviewedCount).toBe(6);
    expect(users.getState().dailyTask.userId).toBe(card.userId);
    await expect(fetchLanguageProfile(client, card.userId, 'ko')).rejects.toThrow('不匹配');
    expect(grades).toBe(2);
    expect(doc.body.textContent).not.toContain('完整应用');
    expect(calls).toEqual([]);
  } finally {
    onlineManager.setOnline(online);
    globalThis.fetch = original;
    dom.teardown();
    client.clear();
  }
}, 15000);
