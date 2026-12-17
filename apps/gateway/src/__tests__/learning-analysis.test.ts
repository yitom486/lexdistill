import { AssessmentTurns } from '../modules/learning-progress/application/assessment-turns.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';
import type { GatewayDeps } from '../composition/gateway-deps.js';
import { describe, expect, it, beforeEach } from 'bun:test';
import { ok, err, isOk, type Result, BusinessError } from '@lexdistill/shared';
import type { AgentAdapter, AgentSession } from '@lexdistill/agent-runtime';
import type { LearnerRepository, LearnerProfileSnapshot } from '@lexdistill/learner-core';
import type { Flashcard } from '@lexdistill/protocol';
import {
  runLearningAnalysis,
  buildAnalysisSnapshot,
  __resetAnalysisCacheForTest,
} from '../modules/learning-progress/application/learning-analysis.js';
import { ANALYSIS_SYSTEM_PROMPT } from '@lexdistill/ai-content';

// ---------- mock repo ----------
function makeMockRepo(opts: {
  weaknesses?: { skillId: string; name: string; proficiency: number; consecutiveErrors: number }[];
  dueCardsCount?: number;
  unresolvedMistakesCount?: number;
  streakDays?: number;
  dailyGoalQuizzes?: number;
}): LearnerRepository {
  const weaknesses = opts.weaknesses ?? [];
  const snapshot: LearnerProfileSnapshot = {
    userId: 'u1',
    targetLanguage: 'en',
    overallLevel: 'B1',
    profile: {
      userId: 'u1',
      targetLanguage: 'en',
      studyGoal: 'CET6',
      learnerLevel: 'INTERMEDIATE',
      streakDays: opts.streakDays ?? 0,
      dailyGoalQuizzes: opts.dailyGoalQuizzes ?? 5,
      dailyGoalCards: 10,
    } as never,
    strengths: [],
    weaknesses: weaknesses.map((w) => ({
      id: w.skillId,
      dimension: 'GRAMMAR',
      name: w.name,
      proficiency: w.proficiency,
      totalAttempts: 10,
      correctAttempts: 3,
      consecutiveErrors: w.consecutiveErrors,
      status: 'WEAKNESS',
    })),
    allMetrics: [],
    dailyTask: {
      userId: 'u1',
      activityDate: '2026-09-05',
      language: 'en',
      quizzesCount: 2,
      dailyGoalQuizzes: opts.dailyGoalQuizzes ?? 5,
      cardsReviewedCount: 0,
      dailyGoalCards: 10,
      listeningMinutes: 0,
      mistakesResolvedCount: 0,
      readingCount: 0,
      isGoalCompleted: false,
      streakDays: opts.streakDays ?? 0,
      intensityLevel: 0,
      isOvertimeBurst: false,
      completedAt: null,
    },
    updatedAt: new Date().toISOString(),
  };
  const dueCards: Flashcard[] = Array.from({ length: opts.dueCardsCount ?? 0 }, (_, i) => ({
    id: `c${i}`,
  })) as unknown as Flashcard[];
  const mistakes = Array.from({ length: opts.unresolvedMistakesCount ?? 0 }, (_, i) => ({
    id: `m${i}`,
  }));
  return {
    getProfileSnapshot: async () => ok(snapshot),
    countDueCards: async () => ok(dueCards.length),
    getDueCards: async () => ok(dueCards),
    getMistakes: async () => ok(mistakes as never),
  } as unknown as LearnerRepository;
}

// ---------- mock adapter ----------
type StreamScenario = { kind: 'success'; text: string } | { kind: 'error' } | { kind: 'create-fail' };

/** M7-9 修正：记录 ai-content port 输入落到 Adapter 的实况。 */
export interface MockAdapterSpy {
  createSessionInput?: unknown;
  sendMessages?: unknown[];
}

function makeMockAdapter(scenario: StreamScenario, spy?: MockAdapterSpy): AgentAdapter {
  const session: AgentSession = {
    sessionId: 's1',
    send: async function* (...args: unknown[]) {
      spy?.sendMessages?.push(args[0]);
      if (scenario.kind === 'success') {
        yield { type: 'TEXT_DELTA' as const, delta: scenario.text };
        yield { type: 'COMPLETED' as const };
      } else {
        yield {
          type: 'ERROR' as const,
          error: new BusinessError('E_CODEX_TURN', '模型流错误', 'AGENT_RUNTIME'),
        };
      }
    },
    submitToolResult: async () => ok(undefined),
    submitApproval: async () => ok(undefined),
    steer: async () => ok(undefined),
    interrupt: async () => ok(undefined),
    close: async () => ok(undefined),
  };
  return {
    id: 'mock',
    name: 'mock',
    createSession: async (...args: unknown[]) => {
      spy && (spy.createSessionInput = args[0]);
      return scenario.kind === 'create-fail'
        ? err(new BusinessError('E_CODEX_SESSION_CREATE', '建会话失败', 'AGENT_RUNTIME'))
        : ok(session);
    },
    resumeSession: async () => ok(session),
  };
}

describe('runLearningAnalysis', () => {
  beforeEach(() => __resetAnalysisCacheForTest());

  it('returns AI report on success and caches it', async () => {
    const repo = makeMockRepo({ weaknesses: [{ skillId: 's1', name: '时态', proficiency: 0.3, consecutiveErrors: 2 }] });
    const adapter = makeMockAdapter({
      kind: 'success',
      text: JSON.stringify({
        summary: '时态需加强',
        suggestions: [{ kind: 'WEAKNESS', title: '时态', detail: '多做靶向练习', skillId: 's1' }],
      }),
    });
    const res = await runLearningAnalysis({ adapter, repo, userId: 'u1' });
    expect(isOk(res)).toBe(true);
    if (!isOk(res)) return;
    expect(res.value.source).toBe('ai');
    expect(res.value.suggestions[0]?.title).toBe('时态');

    // 第二次命中缓存
    const res2 = await runLearningAnalysis({ adapter, repo, userId: 'u1' });
    expect(isOk(res2)).toBe(true);
    if (!isOk(res2)) return;
    expect(res2.value.source).toBe('cached');
  });

  it('falls back to local rules when model fails and no cache', async () => {
    const repo = makeMockRepo({ dueCardsCount: 5, unresolvedMistakesCount: 1 });
    const adapter = makeMockAdapter({ kind: 'error' });
    const res = await runLearningAnalysis({ adapter, repo, userId: 'u1' });
    expect(isOk(res)).toBe(true);
    if (!isOk(res)) return;
    expect(res.value.source).toBe('local-rules');
    expect(res.value.suggestions.some((s) => s.kind === 'PLAN')).toBe(true);
  });

  it('falls back to create-fail with local rules', async () => {
    const repo = makeMockRepo({});
    const adapter = makeMockAdapter({ kind: 'create-fail' });
    const res = await runLearningAnalysis({ adapter, repo, userId: 'u1' });
    expect(isOk(res)).toBe(true);
    if (!isOk(res)) return;
    expect(res.value.source).toBe('local-rules');
  });

  it('prefers stale cache over local rules when model fails', async () => {
    const repo = makeMockRepo({});
    // 先成功一次建立缓存
    const okAdapter = makeMockAdapter({
      kind: 'success',
      text: JSON.stringify({ summary: 'AI 总览', suggestions: [{ kind: 'TIP', title: 'AI建议', detail: 'd' }] }),
    });
    await runLearningAnalysis({ adapter: okAdapter, repo, userId: 'u1', ttlMs: 1 });
    // 缓存已过期，但模型失败时应回退到该缓存
    await new Promise((r) => setTimeout(r, 5));
    const failAdapter = makeMockAdapter({ kind: 'error' });
    const res = await runLearningAnalysis({ adapter: failAdapter, repo, userId: 'u1' });
    expect(isOk(res)).toBe(true);
    if (!isOk(res)) return;
    expect(res.value.source).toBe('cached');
    expect(res.value.summary).toBe('AI 总览');
  });

  it('forceRefresh bypasses cache and calls model again', async () => {
    const repo = makeMockRepo({});
    const adapter = makeMockAdapter({
      kind: 'success',
      text: JSON.stringify({ summary: '新分析', suggestions: [] }),
    });
    await runLearningAnalysis({ adapter, repo, userId: 'u1' });
    const res = await runLearningAnalysis({ adapter, repo, userId: 'u1', forceRefresh: true });
    expect(isOk(res)).toBe(true);
    if (!isOk(res)) return;
    expect(res.value.source).toBe('ai');
    expect(res.value.summary).toBe('新分析');
  });

  it('ai-content 的 systemPrompt/message/tools 原样落到 Adapter', async () => {
    const repo = makeMockRepo({});
    const spy: MockAdapterSpy = { sendMessages: [] };
    const adapter = makeMockAdapter(
      {
        kind: 'success',
        text: JSON.stringify({ summary: 's', suggestions: [] }),
      },
      spy
    );
    const res = await runLearningAnalysis({ adapter, repo, userId: 'u1' });
    expect(isOk(res)).toBe(true);
    const created = spy.createSessionInput as {
      systemPrompt?: unknown;
      tools?: unknown;
      userId?: unknown;
      sessionId?: unknown;
    };
    // systemPrompt 与 tools 来自 ai-content（非 Gateway 自造）
    expect(created.systemPrompt).toBe(ANALYSIS_SYSTEM_PROMPT);
    expect(created.tools).toEqual([]);
    expect(created.userId).toBe('u1');
    expect(typeof created.sessionId).toBe('string');
    const sent = spy.sendMessages?.[0] as { message?: unknown };
    expect(String(sent?.message)).toContain('学习快照');
    expect(String(sent?.message)).not.toContain('u1');
  });
});

describe('buildAnalysisSnapshot', () => {
  it('assembles snapshot from repo', async () => {
    const repo = makeMockRepo({
      weaknesses: [{ skillId: 's1', name: 'w', proficiency: 0.2, consecutiveErrors: 3 }],
      dueCardsCount: 4,
      unresolvedMistakesCount: 2,
      streakDays: 5,
    });
    const res = await buildAnalysisSnapshot(repo, 'u1');
    expect(isOk(res)).toBe(true);
    if (!isOk(res)) return;
    expect(res.value.dueCardsCount).toBe(4);
    expect(res.value.unresolvedMistakesCount).toBe(2);
    expect(res.value.weaknesses[0]?.skillId).toBe('s1');
    expect(res.value.streakDays).toBe(5);
  });
});

it('isolates the cache across tracks, goals, evidence, databases, runtimes and models', async () => {
  const db = new DrizzleLearnerRepository(':memory:');
  const other = new DrizzleLearnerRepository(':memory:');
  try {
    const spy: MockAdapterSpy = { sendMessages: [] };
    const adapter = makeMockAdapter({ kind: 'success', text: JSON.stringify({ summary: 'test', suggestions: [] }) }, spy);
    const run = (args: Partial<Parameters<typeof runLearningAnalysis>[0]> = {}) =>
      runLearningAnalysis({ repo: db, adapter, userId: 'probe', ...args });
    expect(await run()).toMatchObject({ value: { language: 'en', source: 'ai' } });
    expect(await run()).toMatchObject({ value: { source: 'cached' } });
    expect((await db.updateLearnerProfile('probe', { targetLanguage: 'ja' })).ok).toBe(true);
    expect(await run()).toMatchObject({ value: { language: 'ja', source: 'ai' } });
    expect(await run({ language: 'en' })).toMatchObject({ value: { language: 'en', source: 'cached' } });
    expect((await db.updateLearnerProfile('probe', { studyGoal: 'JLPT_N3' })).ok).toBe(true);
    expect(await run()).toMatchObject({ value: { source: 'ai' } });
    expect((await db.updateLearnerProfile('probe', { examDate: '2028-12-01' })).ok).toBe(true);
    expect(await run({ adapter: makeMockAdapter({ kind: 'error' }), forceRefresh: true })).toMatchObject({
      value: { source: 'local-rules', language: 'ja' },
    });
    expect(await run()).toMatchObject({ value: { source: 'ai' } });
    expect((await db.saveSkillMetric('probe', { id: 'jp.reading.test', name: '阅读', dimension: 'READING',
      totalAttempts: 1, correctAttempts: 1, consecutiveErrors: 0, proficiency: 1, status: 'NORMAL' })).ok).toBe(true);
    expect(await run()).toMatchObject({ value: { source: 'ai' } });
    expect(await run({ model: 'different' })).toMatchObject({ value: { source: 'ai', model: 'different' } });
    expect(await run({ adapter: { ...adapter, id: 'different' } })).toMatchObject({ value: { source: 'ai' } });
    expect(await run({ repo: other })).toMatchObject({ value: { source: 'ai', language: 'en' } });
    expect(await run({ userId: 'second' })).toMatchObject({ value: { userId: 'second', source: 'ai' } });
    expect(spy.sendMessages).toHaveLength(9);
  } finally { db.getRawDb().close(); other.getRawDb().close(); }
});

it('checks ownership and read failures before using a cached report or sending any new data', async () => {
  const repo = makeMockRepo({});
  const spy: MockAdapterSpy = { sendMessages: [] };
  const adapter = makeMockAdapter({ kind: 'success', text: '{"summary":"s","suggestions":[]}' }, spy);
  const opts = { repo, adapter, userId: 'u1' };
  expect((await runLearningAnalysis(opts)).ok).toBe(true);
  expect((await runLearningAnalysis({ ...opts, userId: 'wrong' })).ok).toBe(false);
  expect((await runLearningAnalysis({ ...opts, language: 'ja' })).ok).toBe(false);
  repo.getMistakes = async () => err(new BusinessError('E_DB', '库错', 'DATABASE'));
  expect(await runLearningAnalysis(opts)).toMatchObject({ ok: false, error: { code: 'E_DB' } });
  expect(spy.sendMessages).toHaveLength(1);
});

it('counts due cards beyond the list limit without creating demo cards or mixing languages', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const db = repo.getRawDb();
  try {
    // 初始化库自带示例卡。先清空内存夹具再证明只读分析不会重建这些卡。
    db.run("DELETE FROM flashcards WHERE user_id = 'student_web_01'");
    expect(await buildAnalysisSnapshot(repo, 'student_web_01')).toMatchObject({ value: { dueCardsCount: 0 } });
    expect(db.query('SELECT count(*) AS n FROM flashcards').get()).toEqual({ n: 0 });
    db.run(`INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs)
      WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<206)
      SELECT 'c'||n,'probe',CASE WHEN n=1 THEN 'ja' ELSE 'en' END,'VOCABULARY','f','b','[]',
        CASE WHEN n=2 THEN '{"dueAt":"2099-01-01T00:00:00.000Z"}' ELSE '{"dueAt":"2020-01-01T00:00:00.000Z"}' END FROM seq`);
    expect(await buildAnalysisSnapshot(repo, 'probe')).toMatchObject({ value: { dueCardsCount: 204 } });
  } finally { db.close(); }
});

it('honors the explicit analysis route language and rejects invalid tracks before starting the model', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const spy: MockAdapterSpy = { sendMessages: [] };
  const adapter = makeMockAdapter({ kind: 'success', text: '{"summary":"s","suggestions":[]}' }, spy);
  const api = createLearningProgressRoutes({ repo, server: { assessmentTurns: new AssessmentTurns(), resolveAgentAdapter: () => adapter } } as unknown as GatewayDeps);
  try {
    expect((await api.request('/api/learning/analysis/probe?lang=zz')).status).toBe(400);
    const res = await api.request('/api/learning/analysis/probe?lang=ko');
    expect(await res.json()).toMatchObject({ language: 'ko', userId: 'probe', source: 'local-rules' });
    expect(spy.sendMessages).toHaveLength(0);
    const confirmed = await api.request('/api/learning/analysis/probe?lang=ko&refresh=1');
    expect(await confirmed.json()).toMatchObject({ language: 'ko', userId: 'probe', source: 'ai' });
    expect(spy.sendMessages).toHaveLength(1);
  } finally { repo.getRawDb().close(); }
});

it('does not substitute a cached report or local advice when a cancelled analysis failed to release', async () => {
  const repo = makeMockRepo({});
  const adapter = makeMockAdapter({ kind: 'success', text: '{"summary":"ok","suggestions":[]}' });
  const input = { adapter, repo, userId: 'u1' };
  expect(await runLearningAnalysis(input)).toMatchObject({ ok: true });
  const controller = new AbortController();
  controller.abort();
  expect(await runLearningAnalysis({ ...input, signal: controller.signal }))
    .toMatchObject({ ok: false, error: { code: 'E_TEXT_CANCELLED' } });
  for (const reason of ['interrupt', 'close', 'timeout'] as const) {
    const control = new AbortController();
    const failure = err(new BusinessError('E_TEST', '测试失败', 'AGENT_RUNTIME'));
    const broken: AgentAdapter = { ...adapter, createSession: async options => {
      const opened = await adapter.createSession(options);
      if (!opened.ok) return opened;
      return ok({ ...opened.value,
        send: async function* () {
          if (reason === 'timeout') {
            yield { type: 'ERROR' as const, error: new BusinessError('E_TEXT_TIMEOUT', '超时', 'AGENT_RUNTIME') };
          } else {
            if (reason === 'interrupt') control.abort();
            yield { type: 'COMPLETED' as const, finalOutput: '{"summary":"late","suggestions":[]}' };
          }
        },
        interrupt: async () => reason === 'interrupt' ? failure : ok(undefined),
        close: async () => reason === 'close' ? failure : ok(undefined),
      });
    } };
    expect(await runLearningAnalysis({ ...input, adapter: broken, signal: control.signal, forceRefresh: true }))
      .toMatchObject({ ok: false, error: { code: {
        interrupt: 'E_TEXT_STOP_UNCONFIRMED', close: 'E_TEXT_CLEANUP', timeout: 'E_TEXT_TIMEOUT',
      }[reason] } });
  }
});

it('awaits analysis stop and release on gateway shutdown, including failed close', async () => {
  for (const failClose of [false, true]) {
    const repo = makeMockRepo({});
    const turns = new AssessmentTurns();
    const signals: string[] = [];
    const started = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    const adapter = makeMockAdapter({ kind: 'error' });
    const slow: AgentAdapter = { ...adapter, createSession: async options => {
      const opened = await adapter.createSession(options);
      if (!opened.ok) return opened;
      return ok({ ...opened.value,
        send: async function* () {
          started.resolve();
          await ended.promise;
          yield { type: 'COMPLETED' as const, finalOutput: '{"summary":"late","suggestions":[]}' };
        },
        interrupt: async () => { signals.push('stop'); ended.resolve(); return ok(undefined); },
        close: async () => {
          signals.push('close');
          return failClose ? err(new BusinessError('E_TEST', '未确认', 'AGENT_RUNTIME')) : ok(undefined);
        },
      });
    } };
    const api = createLearningProgressRoutes({ repo, server: {
      assessmentTurns: turns, resolveAgentAdapter: () => slow,
    } } as unknown as GatewayDeps);
    const request = api.request('/api/learning/analysis/u1?lang=en&refresh=1');
    try {
      await started.promise;
      if (failClose) await expect(turns.shutdown()).rejects.toThrow('未确认');
      else await turns.shutdown();
      expect(signals).toEqual(['stop', 'close']);
      const result = await request;
      expect(result.ok).toBe(false);
      expect(await result.json()).toMatchObject({ error: { code: failClose ? 'E_TEXT_CLEANUP' : 'E_TEXT_CANCELLED' } });
    } finally { ended.resolve(); await request; }
  }
});
