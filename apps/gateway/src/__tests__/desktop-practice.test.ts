import { test, expect } from 'bun:test';
import { desktopReviewPipe } from '../bootstrap/desktop-review.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { createPracticeRoutes } from '../modules/practice/http/practice-routes.js';
import { LearningAssessTool } from '../modules/practice/tools/learning-assess-tool.js';
import { buildAnalysisSnapshot } from '../modules/learning-progress/application/learning-analysis.js';

const userId = 'student_web_01';

test('练习草案依据请求的语种，不能混入当前轨道的薄弱项', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const server = new GatewayServer(repo);
  const app = createPracticeRoutes({ repo, server, port: 0 });
  try {
    const update = await repo.updateLearnerProfile(userId, { targetLanguage: 'ja' });
    if (!update.ok) throw update.error;
    const db = repo.getRawDb();
    db.run('DELETE FROM flashcards');
    for (const [language, id] of [
      ['ja', 'jp.test'],
      ['en', 'en.test'],
    ] as const) {
      db.run(
        `INSERT INTO skill_metrics(user_id,language,skill_id,name,dimension,proficiency,total_attempts,correct_attempts,consecutive_errors,status)
        VALUES(?,?,?,?,'GRAMMAR',0.1,10,1,3,'WEAKNESS')`,
        [userId, language, id, id]
      );
    }
    const post = (language: string) =>
      app.request('/api/practice/templates/propose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, language }),
      });
    const response = await post('en');
    expect(await response.json()).toMatchObject({
      userId,
      language: 'en',
      blocks: [{ skillIds: ['en.test'] }, { kind: 'VOCAB_NEW' }],
    });
    expect((await post('xx')).status).toBe(400);
  } finally {
    await server.telemetry.shutdown();
    repo.getRawDb().close();
  }
});

test('独立评测与学情快照拒绝错档案、混题及断开的桌面回执', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const frames: { id: string; input: unknown }[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), (line) =>
    frames.push(JSON.parse(line.slice(line.indexOf('{'))))
  );
  repo.nativeStudy = pipe.study;
  const tool = new LearningAssessTool(repo);
  const ctx = { userId, sessionId: 'separate' };
  const item = {
    language: 'ko' as const,
    prompt: 'greeting',
    standardAnswer: '안녕',
    userSubmission: '안녕',
  };
  const reply = (study: unknown) =>
    pipe.receive('@review ' + JSON.stringify({ id: frames.shift()!.id, study }));
  try {
    const single = tool.execute({ action: 'grade', ...item }, ctx);
    expect(frames[0]?.input).toMatchObject({ operation: 'studyAssess', userId });
    reply({ operation: 'studyAssess', userId: 'foreign', results: [] });
    expect((await single).ok).toBeFalse();
    const batch = tool.execute({ action: 'grade_batch', items: [{ itemId: 'a', ...item }] }, ctx);
    expect(frames[0]?.input).toMatchObject({ operation: 'studyAssess', userId, items: [{ itemId: 'a' }] });
    const original = await tool.execute({ action: 'grade', ...item }, { ...ctx, userId: 'another' });
    if (!original.ok) throw original.error;
    reply({
      operation: 'studyAssess',
      userId,
      languages: ['ko'],
      data: {
        results: [{ itemId: 'b', grading: original.value }],
        summary: { total: 1, correct: 1, averageScore: 100, commonIssues: [] },
      },
    });
    expect((await batch).ok).toBeFalse();
    const analysis = buildAnalysisSnapshot(repo, userId, 'ja');
    expect(frames[0]?.input).toEqual({ operation: 'studyAnalysis', userId, language: 'ja' });
    reply({ operation: 'studyAnalysis', userId, language: 'en' });
    expect((await analysis).ok).toBeFalse();
    pipe.close();
    expect((await tool.execute({ action: 'grade', ...item }, ctx)).ok).toBeFalse();
    expect((await buildAnalysisSnapshot(repo, userId, 'ja')).ok).toBeFalse();
  } finally {
    pipe.close();
    repo.getRawDb().close();
  }
});
