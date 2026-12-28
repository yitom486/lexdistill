import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import type { AgentAdapter, AgentSession } from '@lexdistill/agent-runtime';
import { ok } from '@lexdistill/shared';
import { PrintedTargetSchema, PrintedPreviewSchema, PrintedDraftSchema } from '@lexdistill/protocol';
import { PrintedKeySchema } from '@lexdistill/document-model';
import { userId } from './desktop-fixture-api.js';

export async function checkDesktopPrinted() {
  const { drizzleRepo: repo } = await import('../src/index.js');
  const { GatewayServer } = await import('../src/runtime/gateway-runtime.js');
  const { testRuntimeDir } = await import('../src/modules/library/__tests__/pdf-test-runtime.js');
  const { createPrintedAnswerRoutes } =
    await import('../src/modules/learning-progress/http/printed-answer-routes.js');
  const { createTextbookPracticeRoutes } =
    await import('../src/modules/practice/http/textbook-practice-routes.js');
  const database = process.env.LEXDISTILL_DB;
  assert(database && process.env.NODE_ENV === 'test');
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]);
  pdf.addPage([200, 200]).drawText('2');
  const bytes = await pdf.save();
  const filePath = join(dirname(database), 'print-fixture.pdf');
  const fingerprint = createHash('sha256').update(bytes).digest('hex');
  const documentId = 'printed-host',
    chapterId = 'exercise';
  const db = repo.getRawDb();
  const seeded = await repo.seedTextbookTocSkeleton({
    userId,
    documentId,
    title: 'Printed',
    language: 'ja',
    sourceFingerprint: fingerprint,
    entries: [
      { id: chapterId, title: '第１课 问候', level: 'lesson', startPage: 1, endPage: 1 },
      { id: 'key', title: '练习Ⅱ参考答案', level: 'lesson', startPage: 2, endPage: 2 },
    ],
  });
  assert(seeded.ok);
  const prompt = '练习Ⅱ-1 (1) 田中（ ） (2) 出発（ ）';
  const written = await repo.writeTextbookContent({ userId, documentId, chapterId }, 'exercises', {
    source: 'TEXTBOOK',
    items: [
      { type: 'FILL_BLANK', prompt, answer: ['旧', 'はい'], difficultyTier: 1, difficultyReason: 'basic' },
    ],
  });
  assert(written.ok);
  const row = db
    .query<{ id: string }, [string]>('SELECT id FROM textbook_exercise_items WHERE document_id=?')
    .get(documentId);
  assert(row);
  const ref = { documentId, chapterId, exerciseId: row.id };
  const group = {
    lesson: '第1課',
    group: '練習 II－1',
    slots: [
      { number: 1, answers: ['です'] },
      { number: 2, answers: ['はい', 'ええ'] },
    ],
  };
  let calls = 0;
  let pages = 2;
  const session: AgentSession = {
    sessionId: 'printed-probe',
    async *send(req) {
      calls++;
      assert.equal(req.attachments?.length, pages);
      assert(!req.message.includes('旧'));
      yield { type: 'COMPLETED', finalOutput: JSON.stringify(group) };
    },
    submitApproval: async () => ok(undefined),
    submitToolResult: async () => ok(undefined),
    interrupt: async () => ok(undefined),
    steer: async () => ok(undefined),
    close: async () => ok(undefined),
  };
  const adapter: AgentAdapter = {
    id: 'printed',
    name: 'printed',
    createSession: async (input) => {
      assert(input.ephemeral);
      assert.deepEqual(input.tools, []);
      return ok(session);
    },
    resumeSession: async () => {
      throw new Error('unexpected resume');
    },
  };
  const server = new GatewayServer(repo, adapter);
  server.getRuntimeOptions = async () => ({ models: [{ value: 'm', label: 'm' }], efforts: ['low'] });
  const deps = { repo, server, port: 0, pdfImportAdapter: adapter };
  const routes = createPrintedAnswerRoutes(deps);
  const post = (name: string, fields: object = {}) =>
    routes.request('/' + userId + '/' + name, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...ref, ...fields }),
    });
  const draft = async (includeNext = true) => {
    pages = includeNext ? 2 : 1;
    const preview = PrintedPreviewSchema.parse(
      await (await post('preview', { page: 1, filePath, includeNext })).json()
    );
    const model = { runtimeId: 'printed', modelId: 'm', effort: 'low' };
    const result = await post('read', { preview, model, consent: true });
    assert(result.ok);
    assert(!(await post('read', { preview, model, consent: true })).ok);
    return PrintedDraftSchema.parse(await result.json());
  };
  const readKey = () =>
    db.query('SELECT printed_key_json FROM textbook_exercise_items WHERE id=?').get(row.id);
  const old = process.env.LEXDISTILL_PDF_RUNTIME_DIR;
  process.env.LEXDISTILL_PDF_RUNTIME_DIR = testRuntimeDir();
  await Bun.write(filePath, bytes);
  const forbidGateway =
    "CREATE TEMP TRIGGER host_key BEFORE UPDATE OF printed_key_json ON textbook_exercise_items BEGIN SELECT RAISE(ABORT,'gateway key'); END";
  db.exec(forbidGateway);
  try {
    assert(!(await post('locate', { chapterId: 'key' })).ok);
    const target = PrintedTargetSchema.parse(await (await post('locate')).json());
    assert.equal(target.hintPage, 2);
    assert.equal(target.count, 2);
    const stale = await draft();
    const modify = db.query('UPDATE textbook_exercise_items SET prompt=? WHERE id=?');
    modify.run(prompt + ' changed', row.id);
    assert(!(await post('confirm', { draft: stale, confirmed: true })).ok);
    modify.run(prompt, row.id);
    const bad = await draft();
    assert(
      !(
        await post('confirm', {
          draft: { ...bad, result: { ...group, slots: group.slots.toReversed() } },
          confirmed: true,
        })
      ).ok
    );
    const blocked = await draft();
    db.exec(
      "CREATE TRIGGER block_write_key BEFORE UPDATE OF printed_key_json ON textbook_exercise_items BEGIN SELECT RAISE(ABORT,'test'); END"
    );
    try {
      assert(!(await post('confirm', { draft: blocked, confirmed: true })).ok);
    } finally {
      db.exec('DROP TRIGGER block_write_key');
    }
    assert.deepEqual(readKey(), { printed_key_json: null });
    const approved = { draft: blocked, confirmed: true };
    const result = await post('confirm', approved);
    assert.equal(result.status, 200);
    const key = PrintedKeySchema.parse(await result.json());
    assert.deepEqual(key.slots, group.slots);
    assert.equal(key.endPage, 2);
    assert.equal(key.fingerprint, fingerprint);
    assert(!(await post('confirm', approved)).ok);
    const practice = createTextbookPracticeRoutes(deps);
    for (const [answer, score] of [
      [['です', 'ええ'], 100],
      [['旧', 'はい'], 50],
      [['×', '×'], 0],
    ] as const) {
      const res = await practice.request('/api/textbook-practice/' + userId + '/submit', {
        method: 'POST',
        body: JSON.stringify({ ...ref, answer, requestId: crypto.randomUUID() }),
      });
      assert.equal((await res.json()).grading.score, score);
    }
    assert.equal(calls, 3, 'retrying the save must not call the model again');
    db.exec('DROP TRIGGER host_key');
    db.query('UPDATE textbook_exercise_items SET printed_key_json=NULL WHERE id=?').run(row.id);
    db.exec(forbidGateway);
    const single = { draft: await draft(false), confirmed: true };
    const confirmed = await post('confirm', single);
    assert.equal(confirmed.status, 200);
    assert.equal(PrintedKeySchema.parse(await confirmed.json()).endPage, undefined);
    assert.equal(calls, 4);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS host_key');
    await server.activeTurns.shutdown();
    await server.acpAdapterPool.closeAll();
    await server.telemetry.shutdown();
    if (old === undefined) delete process.env.LEXDISTILL_PDF_RUNTIME_DIR;
    else process.env.LEXDISTILL_PDF_RUNTIME_DIR = old;
    await unlink(filePath);
  }
}
