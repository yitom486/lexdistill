import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TextbookExerciseAttemptSchema, TextbookGrowthResponseSchema } from '@lexdistill/protocol';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';
import { createTextbookPracticeRoutes } from '../modules/practice/http/textbook-practice-routes.js';

it('keeps a Japanese chapter, wrong choice and revision through reopening, then tests a new context', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lex-book-'));
  const file = join(root, 'isolated.db');
  const scope = { userId: 'owner', documentId: 'book', chapterId: 'demo' };
  const choices = ['これ', 'それ'];
  const open = () => {
    const repo = new DrizzleLearnerRepository(file);
    const server = new GatewayServer(repo, undefined, memoryAcpLedgerBackend());
    const api = createTextbookPracticeRoutes({ repo, server, port: 0 });
    return {
      repo,
      async answer(exerciseId: string, answer: string, requestId: string, previousAttemptId?: string) {
        const response = await api.request('/api/textbook-practice/owner/submit', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId, documentId: 'book', chapterId: 'demo', exerciseId, answer: [answer], previousAttemptId }),
        });
        expect(response.ok).toBe(true);
        return TextbookExerciseAttemptSchema.parse(await response.json());
      },
      async history() {
        const response = await api.request('/api/textbook-practice/owner/growth?documentId=book&chapterId=demo');
        return TextbookGrowthResponseSchema.parse(await response.json());
      },
      async close() {
        await server.activeTurns.shutdown();
        await server.acpAdapterPool.closeAll();
        await server.telemetry.shutdown();
        repo.getRawDb().close();
      },
    };
  };
  let env = open();
  try {
    const { repo } = env;
    const seed = await repo.seedTextbookTocSkeleton({ userId: 'owner', documentId: 'book', title: '日本語', language: 'ja',
      entries: [{ id: 'demo', title: '指示語', level: 'lesson', startPage: 1 }] });
    if (!seed.ok) throw seed.error;
    const write = await repo.writeTextbookContent(scope, 'exercises', { items: [
      { type: 'CHOICE', difficultyTier: 1, difficultyReason: '单个指示词的近称与中称', prompt: '私が持っています。＿は本です。', options: choices, answer: 'これ', explanation: '说话人手中的物品用これ。' },
      { type: 'CHOICE', difficultyTier: 1, difficultyReason: '单个指示词的近称与中称', prompt: 'あなたが持っています。＿は傘です。', options: choices, answer: 'それ', explanation: '听话人手中的物品用それ。' },
    ] });
    if (!write.ok) throw write.error;
    const ids = repo.getRawDb().query<{ id: string }, []>('SELECT id FROM textbook_exercise_items ORDER BY ord').all();
    const requestId = crypto.randomUUID();
    const first = await env.answer(ids[0]!.id, 'それ', requestId);
    expect(first.grading?.score).toBe(0);
    expect((await env.answer(ids[0]!.id, 'それ', requestId)).id).toBe(first.id);
    const fixed = await env.answer(ids[0]!.id, 'これ', crypto.randomUUID(), first.id);
    expect(fixed.submissionKind).toBe('REVISION');
    expect(fixed.grading?.score).toBe(100);
    await env.close();
    env = open();
    const before = await env.history();
    expect(before.history).toHaveLength(2);
    expect(before.history.find(row => row.id === first.id)).toMatchObject({
      answer: ['それ'], snapshot: { documentId: 'book', chapterId: 'demo', chapterTitle: '指示語' },
    });
    const next = await env.answer(ids[1]!.id, 'それ', crypto.randomUUID());
    expect(next.grading?.score).toBe(100);
    expect((await env.history()).summary).toMatchObject({ independentAttempts: 2, revisionAttempts: 1 });
  } finally {
    await env.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
