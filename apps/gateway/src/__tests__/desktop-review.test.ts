import { expect, test } from 'bun:test';
import { ok } from '@lexdistill/shared';
import { ToolRegistry } from '@lexdistill/tool-core';
import { CompletePlanStepTool, LearningPlanTool } from '../transport/tools/learning-plan-tool.js';
import { MistakesListTool } from '../modules/learning-progress/tools/mistakes-list-tool.js';
import { MistakesResolveTool } from '../modules/learning-progress/tools/mistakes-resolve-tool.js';
import { LearningProgressTool } from '../modules/learning-progress/tools/learning-progress-tool.js';
import { StudyTurns } from '../modules/library/application/study-turns.js';
import { desktopReviewPipe } from '../bootstrap/desktop-review.js';
import { createShutdownCommandParser } from '../bootstrap/shutdown-control.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { LearningLibraryTool } from '../modules/library/tools/learning-library-tool.js';
import { reviewCard } from '../modules/review/public.js';

test('coalesced and fragmented review receipts keep their owner and shutdown command', async () => {
  const ids: string[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), frame => ids.push(JSON.parse(frame.split(' ')[2]!).id));
  let stopped = 0;
  const parser = createShutdownCommandParser(() => stopped++, pipe.receive);
  const input = { cardId: 'id', userId: 'u', rating: 'GOOD', expectedDueAt: 'due', expectedReps: 0 } as const;
  const first = pipe.grade(input);
  const second = pipe.grade({ ...input, cardId: 'other' });
  parser.push('x'.repeat(4096) + 'shutdown\n@rev');
  parser.push('iew {"id":"' + ids[1] + '","error":"missing"}\n@review {"id":"' + ids[0] + '","error":"stale"}\r\nshutdown\n');
  const [a, b] = await Promise.all([first, second]);
  expect(stopped).toBe(1);
  expect(!a.ok && a.error.code).toBe('E_STALE_REVIEW');
  expect(!b.ok && b.error.code).toBe('E_NOT_FOUND');
});

test('a closed desktop pipe cannot cause a second write via the standalone scheduler', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  try {
    const pipe = desktopReviewPipe('a'.repeat(32), () => queueMicrotask(pipe.close));
    repo.nativeReview = pipe.grade;
    const userId = 'rc3';
    await repo.saveCard({ id: 'card', userId, type: 'VOCABULARY', front: '词', back: '义', tags: [] });
    const card = await repo.getFlashcard(userId, 'card');
    if (!card.ok) throw card.error;
    const result = await reviewCard(repo, userId, 'card', 'GOOD', card.value.fsrs.dueAt);
    expect(!result.ok && result.error.code).toBe('E_REVIEW_COMMIT');
    expect(repo.getRawDb().query("SELECT id FROM review_schedule_events WHERE user_id='rc3'").all()).toEqual([]);
  } finally { repo.getRawDb().close(); }
});

const attempt = {
  userId: 'student_web_01', documentId: 'book', taskId: 'task', chapterId: 'chapter', attemptId: 'try',
};

test('the desktop accepts a full textbook pool without taking the review slots or mixing receipts', async () => {
  const frames: Array<{id: string; input: unknown}> = [];
  const pipe = desktopReviewPipe('b'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const repo = new DrizzleLearnerRepository(':memory:');
  try {
    repo.nativeChapter = pipe.chapter;
    const claims = Array.from({ length: 16 }, (_, i) => repo.transitionChapterRequest(
      { ...attempt, chapterId: 'chapter-' + i }, { state: 'pending', maxAttempts: 3 }));
    const grade = pipe.grade({ userId: 'u', cardId: 'flash', rating: 'GOOD', expectedDueAt: 'due', expectedReps: 0 });
    expect(frames).toHaveLength(17);
    expect(frames[0]?.input).toEqual({ ...attempt, chapterId: 'chapter-0', change: { state: 'pending', maxAttempts: 3 } });
    const ack = (index: number, chapter: string) => pipe.receive('@review ' + JSON.stringify({ id: frames[index]!.id, chapter }));
    for (let i = 16; i >= 0; --i) ack(i, i === 7 ? 'settled' : 'pending');
    const results = await Promise.all(claims);
    expect(results.filter(r => r.ok)).toHaveLength(15);
    expect(results[7]?.ok).toBe(false);
    expect((await grade).ok).toBe(false);
    const other = await repo.transitionChapterRequest({ ...attempt, userId: 'else' }, { state: 'settled' });
    expect(!other.ok && other.error.code).toBe('E_NOT_FOUND');
    expect(frames).toHaveLength(17);
    const late = repo.abandonChapterRequest({ ...attempt, acceptDuplicateCost: true });
    expect(frames[17]?.input).toEqual({ ...attempt, change: { state: 'abandoned', acceptDuplicateCost: true } });
    pipe.close();
    const result = await late;
    expect(!result.ok && result.error.code).toBe('E_CHAPTER_WRITE');
    const after = await repo.transitionChapterRequest(attempt, { state: 'settled' });
    expect(!after.ok && after.error.code).toBe('E_CHAPTER_WRITE');
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('desktop PDF receipts bind to the correct task and survive long, fragmented UTF-8 frames', async () => {
  const frames: string[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), line => frames.push(line));
  const repo = new DrizzleLearnerRepository(':memory:');
  const parser = createShutdownCommandParser(() => { throw new Error('unexpected shutdown'); }, pipe.receive);
  const entries = Array.from({ length: 180 }, (_, i) => ({
    id: 'chapter-long-' + i, title: '章节 ' + i, level: 'lesson' as const, startPage: i + 1, sortOrder: i + 1,
  }));
  const chapterIds = entries.map(entry => entry.id);
  const plan = { documentId: 'book', userId: attempt.userId, title: '中文', filename: '中文.pdf',
    language: 'ja', entries, chapterIds, inputVersion: 'a'.repeat(64) };
  const task = { id: 'job', documentId: 'book', userId: attempt.userId, filename: plan.filename,
    sourceKind: 'pdf', status: 'processing', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as const;
  const outline = { documentId: 'book', title: '中文', totalEntries: 180, lessonCount: 180, minPage: 1, maxPage: 180 };
  function answer(checkpoint: object) {
    const frame = JSON.parse(frames.at(-1)!.slice(frames.at(-1)!.indexOf('{')));
    const bytes = new TextEncoder().encode('@review ' + JSON.stringify({ id: frame.id, checkpoint }) + '\n');
    for (let i = 0; i < bytes.length; i += 13) parser.push(bytes.slice(i, i + 13));
    return frame.input;
  }
  try {
    repo.nativeCheckpoints = pipe.checkpoints;
    const open = repo.openTextbookImport(plan);
    expect(frames[0]!.length).toBeGreaterThan(8192);
    const request = answer({ task, outline, committed: chapterIds });
    expect(request.operation).toBe('openTextbookImport');
    expect(request.entries[0].sortOrder).toBeUndefined();
    expect(await open).toEqual({ ok: true, value: { task, outline, committed: chapterIds } });
    const duplicate = repo.openTextbookImport(plan);
    answer({ task, outline, committed: [chapterIds[0], chapterIds[0]] });
    expect((await duplicate).ok).toBeFalse();
    const finish = repo.finishTextbookImport({ userId: plan.userId, documentId: plan.documentId,
      taskId: task.id, inputVersion: plan.inputVersion, status: 'done', lessons: 180 });
    answer({ task: { ...task, id: 'other', status: 'done', lessons: 180 } });
    expect((await finish).ok).toBeFalse();
    pipe.close();
    expect((await repo.openTextbookImport(plan)).ok).toBeFalse();
    expect(repo.getRawDb().query('SELECT id FROM document_imports').all()).toEqual([]);
    const other = await repo.openTextbookImport({ ...plan, userId: 'standalone' });
    expect(other.ok).toBeTrue();
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('private lesson commits validate the exact attempt and never fall back after a lost receipt', async () => {
  const frames: string[] = [];
  const pipe = desktopReviewPipe('c'.repeat(32), line => frames.push(line));
  const repo = new DrizzleLearnerRepository(':memory:');
  const change = { kind: 'articles', action: 'add', id: 'line', input: { items: [{ text: '课'.repeat(9000) }] } } as const;
  const stats = { vocabCount: 0, grammarCount: 0, exerciseCount: 0, hasPassage: true };
  const ack = (i: number, lesson: unknown) => {
    const frame = frames[i]!;
    const { id } = JSON.parse(frame.slice(frame.indexOf('{')));
    pipe.receive('@review ' + JSON.stringify({ id, lesson }));
  };
  try {
    repo.nativeLesson = pipe.lesson;
    const writes = Array.from({ length: 16 }, (_, i) => repo.commitTextbookLesson(
      { ...attempt, attemptId: 'try-' + i }, [change]));
    expect(frames).toHaveLength(16);
    expect(frames[0]!.length).toBeGreaterThan(8192);
    const receipt = { documentId: attempt.documentId, lessonId: attempt.chapterId, stats, allLessonsReady: true };
    const reply = (i: number) => ({ userId: attempt.userId, taskId: attempt.taskId, attemptId: 'try-' + i, receipt });
    ack(1, reply(0));
    ack(2, { ...reply(2), receipt: { ...receipt, lessonId: 'other' } });
    ack(3, { ...reply(3), receipt: { ...receipt, stats: { ...stats, grammarCount: -1 } } });
    ack(4, { error: 'E_CONTENT_REF_STALE' });
    ack(5, { error: 'E_LESSON_ROLLBACK' });
    for (const i of [0, 6, 7, 8, 9, 10, 11, 12, 13, 14]) ack(i, reply(i));
    pipe.close();
    const results = await Promise.all(writes);
    expect(results.filter(r => r.ok)).toHaveLength(10);
    for (const i of [1, 2, 3, 15]) {
      const result = results[i]!;
      expect(!result.ok && result.error.code).toBe('E_LESSON_UNCONFIRMED');
      expect(!result.ok && result.error.retryable).toBeFalse();
    }
    const conflict = results[4]!, rollback = results[5]!;
    expect(!conflict.ok && conflict.error.code).toBe('E_CONTENT_REF_STALE');
    expect(!rollback.ok && rollback.error.category === 'DATABASE' && rollback.error.retryable).toBeTrue();
    const standalone = await repo.commitTextbookLesson({ ...attempt, userId: 'other' }, []);
    expect(!standalone.ok && standalone.error.code).toBe('E_NOT_FOUND');
  } finally { pipe.close(); repo.getRawDb().close(); }
});


test('coach tools reject mismatched owners, invalid receipts and uncertain writes', async () => {
  const frames: { id: string; input: Record<string, unknown> }[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const { userId } = attempt;
  const context = { userId, sessionId: 'coach', callId: 'a' };
  const repo = new DrizzleLearnerRepository(':memory:');
  const list = new MistakesListTool(repo);
  const resolve = new MistakesResolveTool(repo);
  const progress = new LearningProgressTool(repo);
  const reply = (study: unknown) => pipe.receive('@review ' + JSON.stringify({ id: frames.shift()!.id, study }));
  const event = { action: 'upsert_skill', skillId: 'en.reading.test', isCorrect: true } as const;
  try {
    repo.nativeStudy = pipe.study;
    expect((await list.execute({ userId: 'other' }, context)).ok).toBeFalse();
    expect((await resolve.execute({ userId: 'other', mistakeId: 'm' }, context)).ok).toBeFalse();
    expect(frames).toHaveLength(0);
    const scope = { operation: 'studyMistakes', userId, language: 'en', resolved: false, limit: 2 };
    const pending = list.execute({ userId, language: 'en', resolved: false, limit: 2 }, context);
    expect(frames[0]?.input).toEqual(scope);
    reply({ ...scope, language: 'ja', items: [] });
    expect((await pending).ok).toBeFalse();
    const question = { id: 'q', type: 'FILL_IN_BLANK', prompt: 'pick', content: 'x', correctAnswer: 'y',
      testedSkillId: 'en.vocab', difficultyTier: 2, explanation: 'ok' };
    const item = { id: 'm', userId, questionId: 'q', question, lastUserSubmission: 'x',
      lastGrading: { questionId: 'q', userSubmission: 'x', isCorrect: false, score: 0, explanation: 'why', correctAnswer: 'y' },
      retryCount: 0, consecutiveCorrect: 0, isResolved: false, recordedAt: '2026-12-15T00:00:00Z' };
    for (const items of [[item, item], [{ ...item, userId: 'other' }], [{ ...item, isResolved: true }],
      [{ ...item, questionId: 'wrong' }], [{ ...item, lastUserSubmission: 'z' }]]) {
      const bad = list.execute({ userId, language: 'en', resolved: false, limit: 2 }, context);
      reply({ ...scope, items });
      expect((await bad).ok).toBeFalse();
    }
    const mark = resolve.execute({ userId, mistakeId: 'm' }, context);
    expect(frames[0]?.input).toEqual({ operation: 'studyResolve', userId, mistakeId: 'm' });
    reply({ operation: 'studyResolve', userId, mistakeId: 'other', resolved: true });
    expect(await mark).toMatchObject({ ok: false, error: { code: 'E_PROGRESS_UNCONFIRMED', retryable: false } });
    const first = progress.execute(event, context);
    const request = frames[0]!.input;
    expect(request).toMatchObject({ operation: 'studyRecord', userId, event });
    const receipt = { operation: 'studyRecord', userId, action: event.action, requestId: request['requestId'] };
    reply({ ...receipt, requestId: 'other' });
    expect((await first).ok).toBeFalse();
    const second = progress.execute(event, context);
    expect(frames[0]?.input).toEqual(request);
    reply(receipt);
    expect(await second).toEqual(ok({ ok: true, action: event.action }));
    const interrupted = progress.execute(event, { ...context, callId: 'b' });
    expect(frames[0]?.input['requestId']).not.toEqual(receipt.requestId);
    pipe.close();
    expect(await interrupted).toMatchObject({ ok: false, error: { code: 'E_PROGRESS_UNCONFIRMED', retryable: false } });
    expect(repo.getRawDb().query('SELECT * FROM skill_metrics').all()).toEqual([]);
    expect((await progress.execute(event, { ...context, userId: 'other' })).ok).toBeTrue();
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('desktop daily plans bind dates, steps and active runs without falling back after a write', async () => {
  const frames: { id: string; input: unknown }[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const { userId } = attempt;
  const context = { userId, sessionId: 'daily' };
  const repo = new DrizzleLearnerRepository(':memory:');
  const tool = new LearningPlanTool(repo);
  const complete = new CompletePlanStepTool(repo);
  const date = '2026-12-18';
  const language = 'en';
  const scope = { userId, language };
  const reply = (study: unknown) => pipe.receive('@review ' + JSON.stringify({ id: frames.shift()!.id, study }));
  const get = () => tool.execute({ action: 'get', language, date }, context);
  const save = () => complete.execute({ stepId: 'step_cards', language, date }, context);
  try {
    const preview = await repo.getOrCreateDailyStudyPlan(userId, date, language, { preview: true });
    if (!preview.ok) throw preview.error;
    const plan = preview.value;
    repo.nativeStudy = pipe.study;
    const request = { operation: 'studyPreview', ...scope, date };
    const first = get();
    expect(frames[0]?.input).toEqual(request);
    reply({ ...request, plan });
    expect(await first).toMatchObject({ ok: true, value: { id: plan.id } });
    for (const bad of [{ userId: 'other' }, { language: 'ja' }, { planDate: '2026-12-17' },
      { completedCount: 999 }, { warmup: undefined }, { steps: [...plan.steps, plan.steps[0]] }]) {
      const pending = get();
      reply({ ...request, plan: { ...plan, ...bad } });
      expect(await pending).toMatchObject({ ok: false, error: { category: 'DATABASE' } });
    }
    const runs = { operation: 'studyRuns', ...scope };
    const run = { ...scope, id: 'r', status: 'IN_PROGRESS', blocks: [{id: 'b', kind: 'QUIZ', count: 2, gradingMode: 'AUTO_IMMEDIATE'}],
      startedAt: plan.createdAt, createdAt: plan.createdAt };
    for (const data of [[run], [run, run], [{ ...run, userId: 'other' }], [{ ...run, language: 'ja' }], [{ ...run, status: 'GRADING' }]]) {
      const pending = tool.execute({ action: 'get_today_run', language }, context);
      expect(frames[0]?.input).toEqual(runs);
      reply({ ...runs, runs: data });
      expect((await pending).ok).toBe(data.length === 1 && data[0] === run);
    }
    const command = { ...request, operation: 'studyCompletion', stepId: 'step_cards' };
    for (const bad of [{ ...command, plan }, { ...command, plan, stepId: 'another' }, { ...request, plan }]) {
      const pending = save();
      expect(frames[0]?.input).toEqual(command);
      reply(bad);
      expect(await pending).toMatchObject({ ok: false, error: { code: 'E_STEP_UNCONFIRMED', retryable: false } });
    }
    const pending = save();
    pipe.close();
    expect(await pending).toMatchObject({ ok: false, error: { code: 'E_STEP_UNCONFIRMED', retryable: false } });
    expect(repo.getRawDb().query('SELECT id FROM daily_study_plans').all()).toEqual([]);
    expect((await tool.execute({ action: 'get', date }, { ...context, userId: 'other' })).ok).toBeTrue();
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('desktop learning plans reject stale and incomplete receipts without retrying local queries', async () => {
  const frames: { id: string; input: unknown }[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const repo = new DrizzleLearnerRepository(':memory:');
  const { userId } = attempt;
  const context = { userId, sessionId: 'plans' };
  const tool = new LearningPlanTool(repo);
  const next = () => tool.execute({ action: 'next', language: 'en' }, context);
  const reply = (study: unknown) => pipe.receive('@review ' + JSON.stringify({ id: frames.shift()!.id, study }));
  const scope = { operation: 'studyPlan', userId, language: 'en' };
  const today = { userId, language: 'en', day: '2026-12-15', result: { state: 'none' } };
  const data = { ...scope, today, studyGoal: 'CET6', attempts: 0, observed: [],
    dailyTask: { quizzesCount: 0, cardsReviewedCount: 0, mistakesResolvedCount: 0, readingCount: 0 },
    dueCardsCount: 2, unresolvedMistakesCount: 1 };
  try {
    repo.nativeStudy = pipe.study;
    const first = next();
    expect(frames[0]?.input).toEqual(scope);
    reply(data);
    expect(await first).toMatchObject({ ok: true, value: { next: 'review_mistakes' } });
    for (const invalid of [{ ...data, today: { ...today, language: 'ja' } }, { ...data, userId: 'other' },
      { ...data, attempts: undefined }, { ...data, dueCardsCount: -1 }, { ...data, language: 'ja' }]) {
      const result = next();
      reply(invalid);
      expect(await result).toMatchObject({ ok: false, error: { category: 'DATABASE' } });
    }
    const resume = next();
    reply({ ...data, today: { ...today, result: { state: 'resume', paperId: 'private-paper' } } });
    const advice = await resume;
    expect(advice).toMatchObject({ ok: true, value: { next: 'resume' } });
    expect(JSON.stringify(advice)).not.toContain('private-paper');
    const badTopics = pipe.study.topics(userId, 'en');
    reply({ operation: 'studyTopics', userId, language: 'ja', groups: {} });
    expect(await badTopics).toMatchObject({ ok: false, error: { category: 'DATABASE' } });
    const list = tool.execute({ action: 'list_templates' }, context);
    const request = { operation: 'studyTemplates', userId, includeDisabled: false };
    expect(frames[0]?.input).toEqual(request);
    reply({ ...request, language: null, templates: [] });
    expect(await list).toEqual(ok([]));
    const template = tool.execute({ action: 'get_template', templateId: 'wanted' }, context);
    reply({ operation: 'studyTemplate', userId, templateId: 'another', template: null });
    expect(await template).toMatchObject({ ok: false, error: { category: 'DATABASE' } });
    const stale = next();
    pipe.receive('@review ' + JSON.stringify({ id: frames.shift()!.id, error: 'stale' }));
    expect(await stale).toMatchObject({ ok: false, error: { code: 'E_ANALYSIS_SCOPE' } });
    const proposal = tool.execute({ action: 'propose', language: 'ko' }, context);
    expect(frames[0]?.input).toEqual({ ...scope, operation: 'studyProposal', language: 'ko' });
    reply(data);
    expect(await proposal).toMatchObject({ ok: false });
    pipe.close();
    expect(await next()).toMatchObject({ ok: false, error: { category: 'DATABASE' } });
    expect((await tool.execute({ action: 'next' }, { ...context, userId: 'independent' })).ok).toBeTrue();
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('a cancelled topic read cannot issue a recommendation in a finished study turn', async () => {
  const { userId } = attempt;
  const context = { userId, sessionId: 'topic-turn' };
  const repo = new DrizzleLearnerRepository(':memory:');
  const turns = new StudyTurns(repo.coachCloze, new ToolRegistry());
  const tool = new LearningPlanTool(repo, turns);
  const sent: string[] = [];
  let active = true;
  const pipe = desktopReviewPipe('c'.repeat(32), line => {
    const { id, input } = JSON.parse(line.slice(line.indexOf('{')));
    sent.push(input.operation);
    const study = input.operation === 'studyPlan' ? {
      ...input, studyGoal: 'CET6', attempts: 0, observed: [], dueCardsCount: 0, unresolvedMistakesCount: 0,
      dailyTask: { quizzesCount: 0, cardsReviewedCount: 0, mistakesResolvedCount: 0, readingCount: 0 },
      today: { userId, language: 'en', day: '2026-12-15', result: { state: 'none' } },
    } : { ...input, groups: {} };
    queueMicrotask(() => {
      if (input.operation === 'studyTopics') active = false;
      pipe.receive('@review ' + JSON.stringify({ id, study }));
    });
  });
  try {
    repo.nativeStudy = pipe.study;
    const result = await turns.run(context, {
      threadId: 'test', language: 'en', active: () => active, text: 'practice', tutorActivity: () => [],
    }, async () => {
      const plan = await tool.execute({ action: 'next', language: 'en', prepare: true }, context);
      return plan.ok ? ok('unexpected') : plan;
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'E_CLOZE_SCOPE' } });
    expect(sent).toEqual(['studyPlan', 'studyTopics']);
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('desktop coach rejects mismatched scopes and incomplete records, even when local SQLite is available', async () => {
  const frames: { id: string; input: { query: unknown; operation: string; userId: string; language: string; threadId: string } }[] = [];
  const pipe = desktopReviewPipe('b'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const repo = new DrizzleLearnerRepository(':memory:');
  const scope = { userId: attempt.userId, language: 'en' as const, threadId: 'coach' };
  const reply = (value: unknown, override = {}) => {
    const frame = frames.shift()!;
    const data = { language: scope.language, threadId: scope.threadId, query: frame.input.query, value, ...override };
    pipe.receive('@review ' + JSON.stringify({ id: frame.id, textbook: { userId: scope.userId, data } }));
  };
  try {
    repo.nativeTextbooks = pipe.textbooks;
    const store = repo.coachCloze;
    const wrong = store.pending(scope);
    expect(frames[0]?.input).toEqual({ ...scope, operation: 'coachRead', query: { kind: 'pending' } });
    reply(null, { threadId: 'another' });
    await expect(wrong).rejects.toMatchObject({ category: 'DATABASE' });
    const broken = store.pending(scope);
    reply({ id: 4, quote: 'A real question.', answer: 'real', choices: ['one', 'two', 'three'] });
    await expect(broken).rejects.toMatchObject({ category: 'DATABASE' });
    const invalid = store.outlook(scope);
    reply({ kind: 'assisted', due: [] });
    await expect(invalid).rejects.toMatchObject({ category: 'DATABASE' });
    const pending = store.outlook(scope);
    reply({ pending: true });
    expect(await pending).toEqual({ pending: true });
    const prepare = store.prepare(scope, [], ['river']);
    reply([]);
    expect(await prepare).toMatchObject({ ok: false, error: { category: 'DATABASE' } });
    pipe.close();
    await expect(store.pending(scope)).rejects.toMatchObject({ category: 'DATABASE' });
    expect(await store.pending({ ...scope, userId: 'standalone' })).toBeNull();
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('late pending questions cannot start an older coach turn or replace a newer one', async () => {
  const frames: { id: string; input: { query: unknown } }[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const repo = new DrizzleLearnerRepository(':memory:');
  const { userId } = attempt;
  const context = { userId, sessionId: 'busy' };
  const prompt = { language: 'en' as const, threadId: 'thread', text: 'next', active: () => true };
  const turns = new StudyTurns(repo.coachCloze, new ToolRegistry());
  const sent: string[] = [];
  const run = (label: string) => turns.run(context, prompt, async () => { sent.push(label); return ok(label); });
  try {
    repo.nativeTextbooks = pipe.textbooks;
    const old = run('old');
    const next = run('new');
    expect(frames).toHaveLength(2);
    for (const { id, input } of frames) {
      const data = { language: 'en', threadId: 'thread', query: input.query, value: null };
      pipe.receive('@review ' + JSON.stringify({ id, textbook: { userId, data } }));
    }
    expect(await old).toMatchObject({ ok: false, error: { code: 'E_CLOZE_SCOPE' } });
    expect(await next).toEqual(ok('new'));
    expect(sent).toEqual(['new']);
    pipe.close();
    expect(await run('closed')).toMatchObject({ ok: false, error: { code: 'E_COACH_READ' } });
    expect(sent).toEqual(['new']);
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('coach candidate batches respect the UTF-8 frame limit, key order and cancellation', async () => {
  const sizes: number[] = [];
  const pipe = desktopReviewPipe('c'.repeat(32), line => {
    const { id, input: { language, threadId, userId, query } } = JSON.parse(line.slice(line.indexOf('{')));
    sizes.push(Buffer.byteLength(line));
    const data = { language, threadId, query, value: query.keys.map((key: string) => key.endsWith('1')) };
    queueMicrotask(() => pipe.receive('@review ' + JSON.stringify({ id, textbook: { userId, data } })));
  });
  try {
    const scope = { userId: attempt.userId, threadId: 'thread', language: 'ja' as const };
    const keys = Array.from({ length: 88 }, (_, i) => '橋'.repeat(350) + i);
    const used = (current: () => boolean) => pipe.textbooks.coach.used(scope, 'materials', keys, current);
    expect(await used(() => true)).toEqual(keys.map(key => key.endsWith('1')));
    expect(sizes.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(8192);
    const before = sizes.length;
    await expect(used(() => sizes.length === before)).rejects.toMatchObject({ code: 'E_CLOZE_SCOPE' });
    expect(sizes.length).toBe(before + 1);
  } finally { pipe.close(); }
});

test('a delayed exact citation cannot preview a question in the next coach turn', async () => {
  const frames: { id: string; input: unknown }[] = [];
  const pipe = desktopReviewPipe('f'.repeat(32), line => {
    const frame = JSON.parse(line.slice(line.indexOf('{')));
    if (frame.input.operation !== 'coachRead') return frames.push(frame);
    const { userId, language, threadId, query } = frame.input;
    const data = { language, threadId, query, value: null };
    queueMicrotask(() => pipe.receive('@review ' + JSON.stringify({ id: frame.id, textbook: { userId, data } })));
  });
  const repo = new DrizzleLearnerRepository(':memory:');
  const { userId, documentId } = attempt;
  const context = { userId, sessionId: 'same-session' };
  const turns = new StudyTurns(repo.coachCloze, new ToolRegistry());
  const tool = new LearningLibraryTool(repo, turns);
  const prompt = { language: 'en' as const, threadId: 'coach', text: 'start', active: () => true };
  const quote = 'Read the original sentence.';
  try {
    repo.nativeTextbooks = pipe.textbooks;
    await turns.run(context, prompt, async () => {
      const pending = tool.execute({ action: 'cloze', language: 'en', documentId, quote, answer: 'original' }, context);
      expect(frames).toHaveLength(1);
      return turns.run(context, { ...prompt, text: 'next' }, async () => {
        const rows = [{ documentId, title: 'Title', sourceKind: 'user_import', language: 'en', chapterId: null,
          ref: documentId, kind: 'document', excerpt: quote }];
        const data = { mode: 'exact', query: quote, filter: { documentId, language: 'en', limit: 1, offset: 0 }, rows };
        pipe.receive('@review ' + JSON.stringify({ id: frames[0]!.id, textbook: { userId, data } }));
        expect(await pending).toMatchObject({ ok: false, error: { code: 'E_CLOZE_SCOPE' } });
        return ok('next');
      });
    });
    expect(await repo.coachCloze.pending({ userId, threadId: 'coach', language: 'en' })).toBeNull();
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('desktop study searches validate scope, evidence and pages without falling back when the pipe closes', async () => {
  const frames: { id: string; input: unknown }[] = [];
  const pipe = desktopReviewPipe('e'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const repo = new DrizzleLearnerRepository(':memory:');
  const { userId, documentId } = attempt;
  const context = { userId, sessionId: 'reader' };
  const tool = new LearningLibraryTool(repo);
  const search = () => tool.execute({ action: 'search', documentId, language: 'ja', query: 'まで', limit: 1 }, context);
  const filter = { documentId, language: 'ja', limit: 2, offset: 0 };
  const first = { documentId, title: 'Book', sourceKind: 'user_import', language: 'ja', chapterId: 'one',
    ref: 'a', kind: 'article', excerpt: '駅まで歩こう。' };
  const data = { filter, mode: 'search', query: 'まで', rows: [first, { ...first, ref: 'b' }] };
  const answer = (body: object) => pipe.receive('@review ' + JSON.stringify({
    id: frames.at(-1)!.id, textbook: { userId, data: body },
  }));
  try {
    repo.nativeTextbooks = pipe.textbooks;
    const page = search();
    expect(frames.at(-1)?.input).toEqual({ operation: 'studySearch', userId, filter, mode: 'search', query: 'まで' });
    answer(data);
    expect(await page).toMatchObject({ ok: true, value: { matches: [first], nextOffset: 1 } });
    for (const bad of [{ mode: 'exact' }, { query: '前' }, { filter: { ...filter, offset: 1 } },
      { rows: [first, first] }, { rows: [{ ...first, language: 'en' }] }, { rows: [{ ...first, documentId: 'other' }] },
      { rows: [{ ...first, kind: 'exercise' }] }, { rows: [{ ...first, excerpt: '无关' }] }]) {
      const request = search();
      answer({ ...data, ...bad });
      expect((await request).ok).toBe(false);
    }
    const cloze = tool.execute({ action: 'cloze', language: 'ja', documentId, quote: first.excerpt, answer: 'まで' }, context);
    expect(frames.at(-1)?.input).toMatchObject({ mode: 'exact', query: first.excerpt, filter: { limit: 1, offset: 0 } });
    answer({ mode: 'exact', query: first.excerpt, filter: { ...filter, limit: 1 }, rows: [first] });
    expect(await cloze).toMatchObject({ ok: true, value: { exercise: { correctAnswer: 'まで', source: { ref: 'a' } } } });
    const discover = () => tool.execute({ action: 'discover', documentId, language: 'ja', query: 'まで', limit: 1 }, context);
    const point = { documentId, documentTitle: 'Book', chapterId: 'one', ref: 'p', title: 'まで', explanation: '终点',
      examples: [{ ref: 'a', quote: first.excerpt }] };
    for (const examples of [[{ ref: 'x', quote: '無関係。' }], [...point.examples, ...point.examples]]) {
      const request = discover();
      answer({ ...data, mode: 'discover', rows: [{ ...point, examples }] });
      expect((await request).ok).toBe(false);
    }
    const valid = discover();
    answer({ ...data, mode: 'discover', rows: [point] });
    expect(await valid).toMatchObject({ ok: true, value: { points: [point] } });
    pipe.close();
    expect((await search()).ok).toBe(false);
    expect((await tool.execute({ action: 'search', language: 'ja', query: 'まで' }, { ...context, userId: 'other' })).ok).toBe(true);
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('native study tool pages and reading positions bind the user, language and document', async () => {
  const frames: {id:string;input:unknown}[] = [];
  const pipe = desktopReviewPipe('d'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const repo = new DrizzleLearnerRepository(':memory:');
  const { userId, documentId } = attempt;
  const tool = new LearningLibraryTool(repo);
  const run = (action: 'list_documents'|'get_document_slice'|'list_annotations') =>
    tool.execute({action, documentId, language:'ja', offset:1, limit:1, start:1, end:4}, {userId,sessionId:'session'});
  function answer(data: object, owner=userId) {
    pipe.receive('@review ' + JSON.stringify({id:frames.at(-1)!.id,textbook:{userId:owner,data}}));
  }
  try {
    repo.nativeTextbooks = pipe.textbooks;
    const pos = repo.getReadingPosition(userId,documentId);
    expect(frames.at(-1)?.input).toEqual({operation:'readingPosition',userId,documentId});
    answer({documentId,locator:{lessonId:'two'},revision:'now'});
    expect(await pos).toEqual({ok:true,value:{userId,documentId,locator:{lessonId:'two'},updatedAt:'now'}});
    const bad = repo.getReadingPosition(userId,documentId);
    answer({documentId:'other',locator:null});
    expect((await bad).ok).toBe(false);
    const page = run('list_documents');
    expect(frames.at(-1)?.input).toMatchObject({operation:'studyCatalog',userId,documentId,language:'ja',offset:1,limit:2});
    answer({offset:1,limit:2,documents:[{id:documentId,title:'Book',language:'ja',sourceKind:'user_import',updatedAt:'now'}]});
    expect(await page).toMatchObject({ok:true,value:{documents:[{id:documentId}],nextOffset:null}});
    const slice = run('get_document_slice');
    expect(frames.at(-1)?.input).toMatchObject({operation:'studySlice',documentId,userId,start:1,end:4});
    answer({documentId,language:'ja',start:1,end:4,units:[55357,56898,27827]});
    expect(await slice).toMatchObject({ok:true,value:{slice:'🙂河'}});
    const mismatch=run('get_document_slice');
    answer({documentId,language:'en',start:1,end:4,units:[65]});
    expect((await mismatch).ok).toBe(false);
    const row = {id:'one',userId,documentId,quote:'text',kind:'VOCAB',createdBy:'USER',createdAt:'now',startOffset:0,endOffset:4};
    const envelope = {documentId,language:'ja',offset:1,limit:2,annotations:[row,{...row,id:'two'}]};
    const notes=run('list_annotations');
    expect(frames.at(-1)?.input).toMatchObject({operation:'studyAnnotations',offset:1,limit:2});
    answer(envelope);
    const result=await notes;
    expect(result).toMatchObject({ok:true,value:{annotations:[{id:'one'}],nextOffset:2}});
    expect(JSON.stringify(result)).not.toContain('userId');
    for (const invalid of [{offset:2},{annotations:[{...row,userId:'other'}]},{annotations:[row,row]}]) {
      const pending=run('list_annotations');
      answer({...envelope,...invalid});
      expect((await pending).ok).toBe(false);
    }
    const quiz=repo.quizQuestions({userId,documentId,chapterId:'two'},1);
    expect(frames.at(-1)?.input).toMatchObject({operation:'quizQuestions',chapterId:'two',count:1});
    answer({documentId,chapterId:'wrong',bookTitle:'a',lessonTitle:'b',language:'ja',questions:[]});
    expect((await quiz).ok).toBe(false);
    pipe.close();
    expect((await run('list_documents')).ok).toBe(false);
    expect((await repo.getReadingPosition('other',documentId))).toEqual({ok:true,value:null});
  } finally {pipe.close();repo.getRawDb().close();}
});

test('desktop import reads reject mismatched chapters, incomplete totals and a closed pipe', async () => {
  const frames: {id: string; input: unknown}[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const repo = new DrizzleLearnerRepository(':memory:');
  const { userId, documentId, chapterId } = attempt;
  const stats = { documentId, lessons: 1, readyLessons: 1, passageLessons: 0, lines: 0, vocab: 0, grammar: 0, exercises: 0,
    lessonDetails: [{ lessonId: chapterId, title: 'A', status: 'ready' as const, hasPassage: false, hasPreview: false, hasSummary: false,
      lineCount: 0, vocabCount: 0, grammarCount: 0, exerciseCount: 0 }] };
  function answer(data: object, owner = userId) {
    const frame = frames.at(-1)!;
    pipe.receive('@review ' + JSON.stringify({ id: frame.id, textbook: { userId: owner, data } }));
  }
  try {
    repo.nativeTextbooks = pipe.textbooks;
    const valid = repo.getTextbookAssetStats(documentId, userId);
    expect(frames[0]?.input).toEqual({ operation: 'assetStats', documentId, userId });
    answer(stats);
    expect(await valid).toEqual({ ok: true, value: stats });
    for (const invalid of [{ lines: 2 }, { readyLessons: 0 }, { documentId: 'wrong' }, { lessonDetails: [] },
      { lessons: 2, readyLessons: 2, lessonDetails: [...stats.lessonDetails, ...stats.lessonDetails] }]) {
      const pending = repo.getTextbookAssetStats(documentId, userId);
      answer({ ...stats, ...invalid });
      expect((await pending).ok).toBe(false);
    }
    const slots = repo.listTextbookLessonSlots(documentId, userId);
    answer({ documentId, slots: [] }, 'another');
    expect((await slots).ok).toBe(false);
    const chapter = repo.readTextbookChapter({ documentId, userId, chapterId });
    expect(frames.at(-1)?.input).toEqual({ operation: 'readChapter', userId, documentId, chapterId });
    answer({ nodeId: chapterId, readAt: new Date().toISOString(), counts: { lines: 0, vocabularies: 0, knowledgePoints: 0, exercises: 0 },
      document: { kind: 'stored', id: documentId, title: '书', language: 'ja', sourceFingerprint: null,
        chapters: [{ id: chapterId, order: 1, status: 'ready', title: 'A', startPage: 1, endPage: 2 }],
        vocabulary: [], grammar: [], articles: [], sentences: [], exercises: [], materials: [{ chapterId: 'other', text: 'B' }] } });
    expect((await chapter).ok).toBe(false);
    const pending = repo.pendingChapterRequests(userId, documentId);
    expect(frames.at(-1)?.input).toEqual({ operation: 'pendingChapters', userId, documentId });
    const entry = { chapterId, taskId: 'task', attemptId: 'try', updatedAt: new Date().toISOString(), title: 'A' };
    answer({ documentId, requests: [entry, entry] });
    expect((await pending).ok).toBe(false);
    const wrong = repo.pendingChapterRequests(userId, documentId);
    answer({ documentId: 'other', requests: [] });
    expect((await wrong).ok).toBe(false);
    const current = repo.pendingChapterRequests(userId, documentId);
    answer({ documentId, requests: [entry] });
    expect(await current).toEqual({ ok: true, value: [entry] });
    pipe.close();
    const result = await repo.getTextbookAssetStats(documentId, userId);
    expect(!result.ok && result.error.code).toBe('E_TEXTBOOK_READ');
    expect((await repo.listTextbookLessonSlots(documentId, 'other')).ok).toBe(true);
  } finally { pipe.close(); repo.getRawDb().close(); }
});

test('desktop previews, ownership and PDF lookups reject cross-document and incomplete receipts', async () => {
  const frames: { id: string; input: unknown }[] = [];
  const pipe = desktopReviewPipe('b'.repeat(32), line => frames.push(JSON.parse(line.slice(line.indexOf('{')))));
  const { documentId, userId, chapterId } = attempt;
  const fingerprint = 'f'.repeat(64);
  const repo = new DrizzleLearnerRepository(':memory:');
  function answer(data: object) {
    pipe.receive('@review ' + JSON.stringify({ id: frames.at(-1)?.id, textbook: { userId, data } }));
  }
  try {
    repo.nativeTextbooks = pipe.textbooks;
    const owner = repo.requireOwnedDocument(userId, documentId);
    expect(frames[0]?.input).toEqual({ operation: 'requireDocument', userId, documentId });
    answer({ documentId: 'other' });
    expect((await owner).ok).toBe(false);
    const scope = { userId, documentId, chapterId };
    const preview = repo.readSavedTextbookChapter(scope);
    expect(frames.at(-1)?.input).toEqual({ operation: 'previewChapter', ...scope });
    answer({ nodeId: chapterId, readAt: new Date().toISOString(), counts: null,
      document: { kind: 'stored', id: documentId, chapters: [] } });
    expect((await preview).ok).toBe(false);
    const lookup = repo.findTextbookIdByFingerprint(userId, fingerprint);
    expect(frames.at(-1)?.input).toEqual({ operation: 'findPdf', userId, fingerprint });
    answer({ fingerprint: 'a'.repeat(64), documentId });
    expect((await lookup).ok).toBe(false);
    const miss = repo.findTextbookIdByFingerprint(userId, fingerprint);
    answer({ fingerprint, documentId: null });
    expect(await miss).toEqual({ ok: true, value: null });
    const inspect = repo.inspectTextbookFingerprint(userId, fingerprint);
    expect(frames.at(-1)?.input).toEqual({ operation: 'inspectPdf', userId, fingerprint });
    answer({ fingerprint, report: { status: 'ready', canDirectlyUse: true, summary: '缺少教材明细' } });
    expect((await inspect).ok).toBe(false);
    pipe.close();
    for (const result of [await repo.findTextbookIdByFingerprint(userId, fingerprint),
      await repo.requireOwnedDocument(userId, documentId), await repo.readSavedTextbookChapter(scope),
      await repo.inspectTextbookFingerprint(userId, fingerprint)]) {
      expect(!result.ok && result.error.code).toBe('E_TEXTBOOK_READ');
    }
  } finally { pipe.close(); repo.getRawDb().close(); }
});
