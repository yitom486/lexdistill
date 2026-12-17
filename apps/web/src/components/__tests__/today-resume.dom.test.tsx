import { expect, it, mock } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../toc/__tests__/dom-setup.js';

it('今日学习按档案接续练习，进入原题不发送作答', async () => {
  if (process.env['UI4_DOM'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '15000', import.meta.path], {
      env: { ...process.env, UI4_DOM: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const writes: string[] = [];
  globalThis.fetch = (async (url, init) => {
    if (init?.method && init.method !== 'GET') writes.push(String(url));
    return Response.json([]);
  }) as typeof fetch;
  mock.module('../practice/QuizRound.js', () => ({ QuizRound: () => null }));
  mock.module('../../queries/profile-plan-analysis.js', () => ({
    useDailyPlanQuery: () => ({ data: null, isError: true }),
    useCompletePlanStepMutation: () => ({ isPending: false }),
  }));
  mock.module('../CourseRouteBanner.js', () => ({ CourseRouteBanner: () => null }));
  mock.module('../exam/ExamPracticeCard.js', () => ({ ExamPracticeCard: () => null }));
  mock.module('../../queries/cards-mistakes-questions.js', () => ({
    useQuestionsQuery: () => ({ data: [] }), useAddCardsMutation: () => ({}),
  }));
  const { ReadingComprehensionWorkbench } = await import('../ReadingComprehensionWorkbench.js');
  const { QUERY_KEYS } = await import('../../queries/query-keys.js');
  const { TodayPlanWorkbench } = await import('../TodayPlanWorkbench.js');
  const { WritingStudioWorkbench } = await import('../WritingStudioWorkbench.js');
  const { AdaptiveQuizWorkbench } = await import('../AdaptiveQuizWorkbench.js');
  const { useStudySessionStore: navigation } = await import('../../stores/useStudySessionStore.js');
  const { useUserProfileStore: users } = await import('../../stores/useUserProfileStore.js');
  const { createWritingSession } = await import('../../stores/writing-session.js');
  const profile = users.getState().profile;
  const prompt = { id: 'first', chinesePrompt: '第一题', standardAnswer: 'example', contextHint: '',
    category: '翻译', grammarFocus: '', testedSkillId: 'en.writing' };
  const studio = createWritingSession(JSON.stringify([profile.userId, 'en', 'studio']));
  const quiz = createWritingSession(JSON.stringify([profile.userId, 'en', 'quiz']));
  function Workspace() {
    const tab = navigation(state => state.activeTab);
    if (tab === 'READING') return <ReadingComprehensionWorkbench />;
    if (tab === 'WRITING') return <WritingStudioWorkbench />;
    if (tab === 'QUIZ') return <AdaptiveQuizWorkbench onOpenTutor={() => {}} />;
    return <TodayPlanWorkbench />;
  }
  const click = async (label: string) => act(async () => {
    const button = [...doc.querySelectorAll('button')].find(b => b.textContent?.includes(label));
    expect(button, label).toBeDefined();
    button!.click();
  });
  const home = async () => act(async () => navigation.getState().setActiveTab('TODAY'));
  const resume = () => doc.querySelector('[aria-label="继续上次练习"]');
  const answer = () => doc.querySelector<HTMLTextAreaElement>('#subjective-answer')?.value;
  try {
    studio.setState({ items: [
      { prompt, text: '' }, { prompt: { ...prompt, id: 'second', chinesePrompt: '第二题' }, text: 'private draft' },
    ], index: 0 });
    quiz.setState({ items: [{ prompt, text: 'other answer', requestId: crypto.randomUUID() }], index: 0 });
    await act(async () => dom.root.render(<QueryClientProvider client={client}><Workspace /></QueryClientProvider>));
    expect(resume()).toBeNull();
    await act(async () => users.setState({ profileLoaded: true }));
    expect(resume()?.textContent).toContain('写作工作室');
    expect(resume()?.textContent).toContain('第 2 / 2 题');
    expect(resume()?.textContent).toContain('批改待核对');
    expect(doc.body.textContent).not.toContain('private draft');
    expect(doc.body.textContent).not.toContain('other answer');
    await act(async () => users.setState({ profile: { ...profile, targetLanguage: 'ja' } }));
    expect(resume()).toBeNull();
    await act(async () => users.setState({ profile: { ...profile, userId: 'another' } }));
    expect(resume()).toBeNull();
    await act(async () => users.setState({ profile }));
    await click('写作工作室');
    expect(answer()).toBe('private draft');
    expect(doc.body.textContent).toContain('第二题');
    await home();
    await click('做题 · 写作');
    expect(answer()).toBe('other answer');
    expect(doc.body.textContent).toContain('仅核对回执');
    expect(doc.body.textContent).not.toContain('核对并重试');
    expect(writes).toEqual([]);
    // A new request retains its model, while a legacy one can only be looked up locally.
    await home();
    quiz.setState({ items: [{
      prompt, text: 'frozen model answer', requestId: crypto.randomUUID(),
      requestModel: { runtimeId: 'codex-native', modelId: 'chosen-model', effort: 'low' },
    }], index: 0 });
    await click('做题 · 写作');
    expect(answer()).toBe('frozen model answer');
    expect(doc.body.textContent).toContain('chosen-model');
    expect(doc.body.textContent).toContain('仅核对回执');
    expect(doc.body.textContent).toContain('核对并重试');
    expect(writes).toEqual([]);
    await home();
    await act(async () => navigation.getState().setActiveTab('QUIZ'));
    expect(answer()).toBeUndefined();
    studio.persist.clearStorage();
    quiz.persist.clearStorage();
    await home();
    expect(resume()).toBeNull();
    const key = [...QUERY_KEYS.READING, profile.userId, 'ai', 'EN'];
    const article = {
      id: 'garden', title: 'Garden', origin: 'ai', language: 'EN', body: 'A blue flower.', difficulty: 1,
      sourceLabel: 'local', questions: [{ id: 'blue', prompt: 'Which color?', correctAnswer: 'B',
        options: [{ key: 'A', text: 'Red' }, { key: 'B', text: 'Blue' }], explanation: 'Blue flower' }],
    };
    client.setQueryData(key, [article]);
    const read = () => act(async () => navigation.getState().setActiveTab('READING'));
    await read();
    await home();
    expect(resume()).toBeNull();
    await read();
    await click('Blue');
    await home();
    expect(resume()?.textContent).toContain('Garden');
    expect(resume()?.textContent).toContain('第 1 / 1 题');
    await click('Garden');
    expect(doc.querySelector('[aria-label="选择答案"] [aria-pressed="true"]')?.textContent).toContain('Blue');
    await home();
    await act(async () => {
      client.setQueryData(key, [{ ...article, id: 'another' }]);
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    expect(resume()).toBeNull();
    await act(async () => {
      client.setQueryData(key, [article]);
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    expect(resume()?.textContent).toContain('Garden');
    await act(async () => {
      client.setQueryData(key, [{ ...article, lastAttempt: {
        setId: 'garden', round: 1, score: 1, proficiency: 1, answers: ['B'], day: '2026-12-16',
      } }]);
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    expect(resume()).toBeNull();
    expect(writes).toEqual([]);
  } finally {
    dom.teardown();
    client.clear();
    globalThis.fetch = original;
  }
}, 20000);
