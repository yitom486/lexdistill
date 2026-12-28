import assert from 'node:assert/strict';
import { z } from 'zod';

const userId = 'student_web_01';
const post = async (base: string, path: string, body: unknown) => {
  const response = await fetch(base + '/api/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const data: unknown = await response.json();
  assert(response.ok, JSON.stringify(data));
  return data;
};

export async function checkPracticeHttp(base: string) {
  const item = { prompt: '地点', standardAnswer: '学校に行く', userSubmission: '学校で行く', language: 'ja' };
  const grade = (body: unknown) => post(base, 'learning/assess/' + userId, body);
  const single = await grade({ action: 'grade', ...item });
  const data = z
    .object({
      source: z.literal('rule'),
      score: z.literal(55),
      isCorrect: z.literal(false),
      negativeTransferTag: z.string(),
    })
    .parse(single);
  const batch = await grade({
    action: 'grade_batch',
    items: [
      { ...item, itemId: 'first' },
      { ...item, itemId: 'second', language: 'ko', standardAnswer: '네', userSubmission: '네' },
    ],
  });
  const answer = z
    .object({
      results: z.array(z.object({ itemId: z.string(), grading: z.unknown() })),
      summary: z.unknown(),
    })
    .parse(batch);
  assert.deepEqual(answer.results[0], { itemId: 'first', grading: single });
  assert.deepEqual(answer.summary, {
    total: 2,
    correct: 1,
    averageScore: 78,
    commonIssues: [data.negativeTransferTag],
  });
  const draft = await post(base, 'practice/templates/propose', { userId, language: 'ko' });
  z.object({
    userId: z.literal(userId),
    language: z.literal('ko'),
    proposalId: z.string().min(1),
    blocks: z.array(z.object({ kind: z.string() })).min(1),
  }).parse(draft);
}

export async function checkDesktopAnalysis() {
  const { drizzleRepo: repo } = await import('../src/index.js');
  const { buildAnalysisSnapshot } =
    await import('../src/modules/learning-progress/application/learning-analysis.js');
  const { DrizzleLearnerRepository } = await import('../src/infrastructure/drizzle-learner-repository.js');
  const path = process.env.LEXDISTILL_DB;
  assert(path && repo.nativeStudy);
  const reference = new DrizzleLearnerRepository(path);
  try {
    for (const lang of ['ja', 'en', 'ko'] as const) {
      const current = await buildAnalysisSnapshot(repo, userId, lang);
      if (!current.ok) throw current.error;
      const old = await buildAnalysisSnapshot(reference, userId, lang);
      if (!old.ok) throw old.error;
      assert.deepEqual({ ...current.value, assembledAt: null }, { ...old.value, assembledAt: null });
    }
  } finally {
    reference.getRawDb().close();
  }
}
