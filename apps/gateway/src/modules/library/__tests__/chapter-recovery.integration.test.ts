import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import type { GatewayDeps } from '../../../composition/gateway-deps.js';
import { BusinessError } from '@lexdistill/shared';
import { createPdfImportRoutes } from '../http/pdf-import-routes.js';
import { harnessInjection, stubPoolDriver } from './agentpool-pipeline-harness.js';
import { deferred, submitRequired } from './textbook-pipeline-fixtures.js';

async function run(dir: string, stage: string) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'chapter-crash-worker.ts'), dir, stage], {
    stdout: 'ignore', stderr: 'pipe',
  });
  // Each process cold-loads the real gateway and its storage dependencies.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, 25_000);
  try {
    const stderr = await new Response(child.stderr).text();
    const code = await child.exited;
    if (timedOut) throw new Error(`Gateway fixture timed out during ${stage}`);
    if (code === 1) throw new Error(stderr);
    return code;
  } finally {
    clearTimeout(timer);
  }
}

describe('chapter request recovery with independent gateway processes', () => {
  for (const [stage, code] of [['before', 80], ['sent', 81], ['saved', 82]] as const) {
    it('reopens the same forced import after exit at ' + stage, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'chapter-recovery-'));
      try {
        expect(await run(dir, stage)).toBe(code);
        const restarted = await run(dir, 'resume');
        expect(readFileSync(join(dir, 'dispatch'), 'utf8')).toBe('ask\n');
        expect(restarted).toBe(stage === 'sent' ? 83 : 0);
        const db = new Database(join(dir, 'test.db'), { readonly: true });
        try {
          expect(db.query('SELECT count(*) AS n FROM textbook_vocabulary').get()).toEqual({ n: stage === 'sent' ? 0 : 1 });
          expect(db.query('SELECT status, lessons FROM document_imports').all()).toEqual([
            stage === 'sent' ? { status: 'processing', lessons: null } : { status: 'done', lessons: 1 },
          ]);
          expect(db.query('SELECT state, attempts FROM textbook_chapter_requests').all()).toEqual([
            { state: stage === 'sent' ? 'pending' : 'committed', attempts: 1 },
          ]);
          expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
          expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
        } finally {
          db.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);
  }
});

const input = {
  userId: 'owner', documentId: 'book', title: 'synthetic',
  tocEntries: [{ id: 'a', title: 'Lesson', level: 'lesson' as const, startPage: 1 }],
  lessonJobs: [{ lessonId: 'a', text: 'private source' }], poolSize: 1, modelRetries: 2,
};
const endpoint = '/api/documents/owner/textbook-pending/book';
const post = (body: object) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

it('blocks a second abandonment and a new dispatch until the host confirms the first write', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const routes = createPdfImportRoutes({ repo } as GatewayDeps);
  const started = deferred(), release = deferred();
  let calls = 0;
  repo.abandonChapterRequest = async () => {
    if (++calls === 1) { started.resolve(); await release.promise; }
    return { ok: true, value: undefined };
  };
  const abandon = () => routes.request(endpoint + '/abandon', post({
    taskId: 'task', chapterId: 'a', attemptId: 'one', acceptDuplicateCost: true,
  }));
  const first = abandon();
  try {
    await started.promise;
    expect((await abandon()).ok).toBe(false);
    expect(calls).toBe(1);
    const next = await repo.executeTextbookPipeline(input);
    expect(!next.ok && next.error.code).toBe('E_IMPORT_ACTIVE');
    release.resolve();
    expect((await first).ok).toBe(true);
    expect((await abandon()).ok).toBe(true);
  } finally { release.resolve(); await first; repo.getRawDb().close(); }
});

it('isolates pending requests and requires an explicit, exact acknowledgement after the worker exits', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const routes = createPdfImportRoutes({ repo } as GatewayDeps);
  const started = deferred(), release = deferred();
  let calls = 0;
  const driver = stubPoolDriver({ ask: async () => {
    calls++;
    started.resolve();
    await release.promise;
    throw new BusinessError('E_TRANSPORT', 'connection lost', 'AGENT_RUNTIME', true);
  } });
  const harness = harnessInjection(repo, undefined, driver);
  const run = repo.executeTextbookPipeline({ ...input, ...harness.extra });
  try {
    await started.promise;
    const pending = await (await routes.request(endpoint)).json() as { requests: Array<{ taskId: string; attemptId: string; chapterId: string }> };
    expect(pending.requests).toHaveLength(1);
    expect(JSON.stringify(pending)).not.toContain('private source');
    const { taskId, attemptId, chapterId } = pending.requests[0]!;
    const body = { taskId, attemptId, chapterId, acceptDuplicateCost: true };
    const abandon = endpoint + '/abandon';
    expect((await routes.request(abandon, post(body))).ok).toBe(false);
    expect((await repo.executeTextbookPipeline({ ...input, ...harness.extra })).ok).toBe(false);
    release.resolve();
    const result = await run;
    expect(result.ok && result.value.failedLessons).toBe(1);
    expect(calls).toBe(1);
    const blocked = await repo.executeTextbookPipeline({ ...input, ...harness.extra, forceOverwrite: true, model: 'different' });
    expect(!blocked.ok && blocked.error.code).toBe('E_CHAPTER_PENDING');
    expect(calls).toBe(1);
    expect((await routes.request(endpoint.replace('owner', 'other'))).ok).toBe(false);
    expect((await routes.request(abandon.replace('owner', 'other'), post(body))).ok).toBe(false);
    expect((await routes.request(abandon, post({ ...body, acceptDuplicateCost: false }))).ok).toBe(false);
    expect((await routes.request(abandon, post({ ...body, attemptId: 'stale' }))).ok).toBe(false);
    expect((await routes.request(abandon, post(body))).ok).toBe(true);
    expect((await routes.request(abandon, post(body))).ok).toBe(false);
    expect(calls).toBe(1);
    const next = harnessInjection(repo, new Map([['a', async scope => {
      await submitRequired((raw, kind) => scope.submission.execute(kind, raw, kind));
    }]]));
    const retry = await repo.executeTextbookPipeline({ ...input, ...next.extra });
    expect(retry.ok && retry.value.allLessonsReady).toBe(true);
    const stale = await repo.commitTextbookLesson({ userId: 'owner', documentId: 'book', chapterId, taskId, attemptId }, []);
    expect(!stale.ok && stale.error.code).toBe('E_CHAPTER_STALE');
    expect(next.driver.asks).toHaveLength(1);
  } finally {
    release.resolve();
    await run;
    repo.getRawDb().close();
  }
});

it('rolls back all learning effects and never calls the model when the dispatch cannot be recorded', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const db = repo.getRawDb();
  try {
    const harness = harnessInjection(repo, new Map([['a', async scope => {
      await submitRequired((raw, kind) => scope.submission.execute(kind, raw, kind));
    }]]));
    db.run(`CREATE TRIGGER fail_dispatch BEFORE UPDATE ON textbook_chapter_requests
      WHEN new.state = 'pending' BEGIN SELECT RAISE(ABORT, 'full'); END`);
    const failed = await repo.executeTextbookPipeline({ ...input, ...harness.extra });
    expect(failed.ok && failed.value.failedLessons).toBe(1);
    expect(harness.driver.asks).toHaveLength(0);
    db.run('DROP TRIGGER fail_dispatch');
    db.run(`CREATE TRIGGER fail_lesson BEFORE INSERT ON textbook_vocabulary
      BEGIN SELECT RAISE(ABORT, 'full'); END`);
    const result = await repo.executeTextbookPipeline({ ...input, ...harness.extra });
    expect(result.ok && result.value.failedLessons).toBe(1);
    expect(harness.driver.asks).toHaveLength(1);
    expect(db.query('SELECT * FROM textbook_knowledge').all()).toEqual([]);
    expect(db.query('SELECT * FROM global_vocabulary').all()).toEqual([]);
    expect(db.query('SELECT state FROM textbook_chapter_requests').get()).toEqual({ state: 'settled' });
  } finally {
    db.close();
  }
});

it('keeps the committed receipt when the final task checkpoint fails', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const db = repo.getRawDb();
  try {
    const harness = harnessInjection(repo, new Map([['a', async scope => {
      await submitRequired((raw, kind) => scope.submission.execute(kind, raw, kind));
    }]]));
    db.run(`CREATE TRIGGER fail_checkpoint BEFORE UPDATE ON document_imports
      WHEN new.status='done' BEGIN SELECT RAISE(ABORT, 'full'); END`);
    const plan = { ...input, ...harness.extra, forceOverwrite: true };
    const failed = await repo.executeTextbookPipeline(plan);
    expect(failed.ok).toBe(false);
    expect(db.query('SELECT state FROM textbook_chapter_requests').get()).toEqual({ state: 'committed' });
    db.run('DROP TRIGGER fail_checkpoint');
    const restored = await repo.executeTextbookPipeline(plan);
    expect(restored.ok && restored.value.task.lessons).toBe(1);
    expect(harness.driver.asks).toHaveLength(1);
    expect(db.query('SELECT status FROM document_imports').all()).toEqual([{ status: 'done' }]);
  } finally {
    db.close();
  }
});

for (const mode of ['confirmed', 'delayed', 'late-success', 'silent']) {
  it('records cancellation only when confirmed by the same ask, mode=' + mode, async () => {
    const confirmed = mode === 'confirmed' || mode === 'delayed';
    const repo = new DrizzleLearnerRepository(':memory:');
    const controller = new AbortController();
    const started = deferred(), release = deferred();
    let cancels = 0;
    const driver = stubPoolDriver({ ask: async () => {
      started.resolve();
      await release.promise;
      return { text: '', stopReason: confirmed ? 'cancelled' : 'end_turn' };
    } });
    driver.cancel = () => {
      cancels++;
      if (mode === 'delayed') setTimeout(() => release.resolve(), 1250);
      else if (mode !== 'silent') release.resolve();
    };
    const harness = harnessInjection(repo, new Map([['a', async scope => {
      await submitRequired((raw, kind) => scope.submission.execute(kind, raw, kind));
    }]]), driver);
    try {
      const running = repo.executeTextbookPipeline({ ...input, ...harness.extra, signal: controller.signal });
      await started.promise;
      controller.abort();
      const result = await running;
      release.resolve();
      expect(!result.ok && result.error.code).toBe('E_CANCELLED');
      expect(cancels).toBe(1);
      const db = repo.getRawDb();
      expect(db.query('SELECT status FROM document_imports').get()).toEqual({ status: 'failed' });
      expect(db.query('SELECT state FROM textbook_chapter_requests').get()).toEqual({ state: confirmed ? 'settled' : 'pending' });
      expect(db.query('SELECT * FROM textbook_vocabulary').all()).toEqual([]);
    } finally {
      release.resolve();
      repo.getRawDb().close();
    }
  });
}

it('cannot reset a used retry budget by reopening a processing import', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const db = repo.getRawDb();
  try {
    const harness = harnessInjection(repo);
    db.run(`CREATE TRIGGER fail_checkpoint BEFORE UPDATE ON document_imports BEGIN SELECT RAISE(ABORT, 'full'); END`);
    const plan = { ...input, ...harness.extra, modelRetries: 1 };
    expect((await repo.executeTextbookPipeline(plan)).ok).toBe(false);
    expect(harness.driver.asks).toHaveLength(2);
    db.run('DROP TRIGGER fail_checkpoint');
    const reopened = await repo.executeTextbookPipeline(plan);
    expect(reopened.ok && reopened.value.failedLessons).toBe(1);
    expect(harness.driver.asks).toHaveLength(2);
  } finally {
    db.close();
  }
});
