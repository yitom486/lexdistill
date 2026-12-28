import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import type { DesktopContentRequest } from '@lexdistill/protocol';

it('断网直接组题，预览不收藏，错语种和错题回执不得转写 HTTP', async () => {
  if (process.env['LEX_CONTENT_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_CONTENT_CHILD: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  let invalid = false;
  const calls: DesktopContentRequest[] = [];
  const network: string[] = [];
  const assessments: unknown[] = [];
  type RuleInput = { itemId: string; language: string; standardAnswer: string; userSubmission: string };
  let badGrade = false;
  async function invoke(cmd: string, args: { request: DesktopContentRequest; items?: RuleInput[] }) {
    if (cmd === 'local_assess_practice' && args.items) {
      const items = args.items;
      assessments.push(items);
      return {
        operation: 'studyAssess',
        userId,
        languages: items.map((item) => (badGrade ? 'en' : item.language)),
        data: {
          results: items.map(({ itemId, standardAnswer }) => ({
            itemId,
            grading: {
              source: 'rule',
              refinementSuggestion: standardAnswer,
              score: 100,
              accuracyRate: 1,
              isCorrect: true,
              mistakeDetected: false,
              grammarFeedback: '正确',
              nativeNuanceAdvice: '自然',
            },
          })),
          summary: { total: items.length, correct: items.length, averageScore: 100, commonIssues: [] },
        },
      };
    }
    if (cmd !== 'local_generate_content') return null;
    const req = args.request;
    calls.push(req);
    const { requestId, kind, language, collect } = req;
    const id = 'q_' + requestId;
    const testedSkillId = 'jp.particle.ka';
    const d = kind === 'dictation';
    const w = kind === 'writing';
    const q = {
      id,
      testedSkillId,
      prompt: '助词',
      content: 'です＿',
      correctAnswer: 'か',
      explanation: '疑问',
      difficultyTier: 2,
      type: d ? 'LISTENING_DICTATION' : w ? 'TRANSLATION' : 'FILL_IN_BLANK',
      ...(d && { dictation: { fullJapanese: 'ですか' } }),
    };
    return {
      userId,
      requestId,
      language: invalid && !d ? 'ko' : language,
      kind,
      summary: '完成',
      questions: [q],
      ...(collect && { collectionId: 'pcol_content_' + requestId }),
      ...(w && {
        writingPrompts: [
          {
            id,
            testedSkillId,
            category: '翻译',
            chinesePrompt: q.prompt,
            contextHint: '问句',
            standardAnswer: 'か',
            grammarFocus: '疑问',
          },
        ],
      }),
      ...(d && {
        dictationItems: [
          {
            id: invalid ? 'other' : id,
            testedSkillId,
            fullJapanese: 'ですか',
            sourceLesson: '会话',
            speaker: 'S',
            chinese: '是吗',
            blankPrompt: '助词',
            clozeDisplay: 'です＿',
            targetWord: 'か',
            furiganaHint: '',
            categoryTag: '',
            grammarExplanation: '疑问',
          },
        ],
      }),
    };
  }
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(
      async (url: Parameters<typeof fetch>[0]) => {
        network.push(String(url));
        throw new Error('unexpected HTTP');
      },
      { preconnect: original.preconnect }
    );
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { useUserProfileStore } = await import('../../stores/useUserProfileStore.js');
    const profile = useUserProfileStore.getState().profile;
    useUserProfileStore.setState({ profile: { ...profile, userId, targetLanguage: 'ja' } });
    const { useGenerateAdaptiveQuizMutation } = await import('../../queries/useAgentMutations.js');
    const { useGenerateWritingPromptsMutation, useGenerateDictationMutation } =
      await import('../../queries/reading-news-queries.js');
    const { useGradeBatchMutation, useGradeSingleMutation } = await import('../../queries/practice-plan.js');
    function useContent() {
      return {
        quiz: useGenerateAdaptiveQuizMutation(),
        single: useGradeSingleMutation(userId),
        batch: useGradeBatchMutation(userId),
        writing: useGenerateWritingPromptsMutation(userId),
        dictation: useGenerateDictationMutation(userId),
      };
    }
    let hooks: ReturnType<typeof useContent>;
    function Test() {
      hooks = useContent();
      return null;
    }
    await act(async () =>
      dom.root.render(
        <QueryClientProvider client={client}>
          <Test />
        </QueryClientProvider>
      )
    );
    await act(async () => {
      expect(await hooks.quiz.mutateAsync({ count: 1 })).toMatchObject({ targetSkillId: 'adaptive' });
      expect(await hooks.writing.mutateAsync({ collect: false, count: 1 })).toMatchObject({
        collected: false,
      });
      expect(await hooks.dictation.mutateAsync(undefined)).toHaveLength(1);
      invalid = true;
      await expect(hooks.quiz.mutateAsync(undefined)).rejects.toThrow('组题结果');
      await expect(hooks.dictation.mutateAsync(undefined)).rejects.toThrow('组题结果');
    });
    expect(calls.map((c) => c.collect)).toEqual([true, false, true, true, true]);
    const { QUERY_KEYS } = await import('../../queries/query-keys.js');
    const saved = [...QUERY_KEYS.PRACTICE_COLLECTIONS, userId, 'ja', true];
    const other = [...QUERY_KEYS.PRACTICE_COLLECTIONS, userId, 'ko', true];
    const questions = [...QUERY_KEYS.QUESTIONS, userId, 'ja'];
    const lastId = () => calls.at(-1)!.requestId;
    const failedQuiz = calls[3]!.requestId;
    const failedDictation = lastId();
    await act(async () => {
      await expect(hooks.writing.mutateAsync({ count: 1 })).rejects.toThrow('组题结果');
      const failedWriting = lastId();
      invalid = false;
      await hooks.quiz.mutateAsync({ count: 1 });
      expect(lastId()).toBe(failedQuiz);
      await hooks.dictation.mutateAsync(undefined);
      expect(lastId()).toBe(failedDictation);
      for (const key of [saved, other, questions]) client.setQueryData(key, []);
      await hooks.writing.mutateAsync({ count: 1 });
      expect(lastId()).toBe(failedWriting);
      expect(client.getQueryState(saved)?.isInvalidated).toBe(true);
      expect(client.getQueryState(questions)?.isInvalidated).toBe(true);
      expect(client.getQueryState(other)?.isInvalidated).toBe(false);
      await hooks.writing.mutateAsync({ count: 1 });
      expect(lastId()).not.toBe(failedWriting);
      client.setQueryData(saved, []);
      await hooks.writing.mutateAsync({ collect: false, count: 1 });
      expect(client.getQueryState(saved)?.isInvalidated).toBe(false);
      invalid = true;
      await expect(hooks.quiz.mutateAsync({ count: 1 })).rejects.toThrow('组题结果');
      const stale = lastId();
      invalid = false;
      await hooks.quiz.mutateAsync({ count: 2 });
      expect(lastId()).not.toBe(stale);
    });
    const grade = {
      prompt: '地点',
      standardAnswer: '学校に行く',
      userSubmission: '学校に行く',
      language: 'ja' as const,
    };
    await act(async () => {
      onlineManager.setOnline(true);
      expect(await hooks.single.mutateAsync(grade)).toMatchObject({ score: 100 });
      onlineManager.setOnline(false);
      const batch = [
        { ...grade, itemId: 'a' },
        { ...grade, language: 'ko' as const, itemId: 'b', standardAnswer: '네', userSubmission: '네' },
      ];
      expect(await hooks.batch.mutateAsync(batch)).toMatchObject({ summary: { correct: 2 } });
      badGrade = true;
      await expect(hooks.single.mutateAsync(grade)).rejects.toThrow('评测结果');
      await expect(hooks.batch.mutateAsync([batch[0]!, batch[0]!])).rejects.toThrow('题目');
    });
    expect(assessments).toHaveLength(3);
    expect(network).toEqual([]);
    useUserProfileStore.setState({ profile });
  } finally {
    await act(async () => {
      await Bun.sleep(0);
      dom.root.render(null);
    });
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
