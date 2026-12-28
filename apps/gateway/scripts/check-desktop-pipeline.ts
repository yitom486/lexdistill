import assert from 'node:assert/strict';
import { TextbookPipelineJobSnapshotSchema } from '@lexdistill/protocol';
import { desktopFixture, userId } from './desktop-fixture-api.js';

const tocEntries = [
  { id: 'unit', level: 'unit', startPage: 1, title: 'Unit 1' },
  { id: 'ch', level: 'chapter', parentId: 'unit', startPage: 1, title: 'Chapter' },
  { id: 'first', level: 'lesson', parentId: 'ch', startPage: 1, title: 'One' },
  { id: 'child', level: 'section', parentId: 'first', startPage: 1, title: 'Section' },
  { id: 'second', level: 'session', parentId: 'ch', startPage: 3, title: 'Two' },
];
const job = {
  title: 'Textbook',
  language: 'ja',
  documentId: 'desktop-plan',
  poolSize: 1,
  modelRetries: 0,
  tocEntries,
  lessonJobs: [
    { lessonId: 'first', text: 'one' },
    { lessonId: 'second', text: 'two' },
  ],
};
const path = 'documents/' + userId + '/textbook-pipeline-jobs';
export async function checkPipeline(base: string, source: boolean) {
  // Never start a real worker: malformed plans must be rejected before dispatch.
  const api = desktopFixture(base);
  await api(
    path,
    { ...job, tocEntries: [{ id: 'bad', level: 'lesson', title: 'Bad', startPage: 4, endPage: 1 }] },
    400
  );
  if (!source) return;

  const { drizzleRepo: repo, gatewayServer: server } = await import('../src/index.js');
  const { createPdfImportRoutes } = await import('../src/modules/library/http/pdf-import-routes.js');
  const { harnessInjection } = await import('../src/modules/library/__tests__/agentpool-pipeline-harness.js');
  const { submitRequired, deferred } =
    await import('../src/modules/library/__tests__/textbook-pipeline-fixtures.js');
  const entered = deferred(),
    release = deferred();
  let paused = false;
  const harness = harnessInjection(
    repo,
    new Map(
      ['first', 'second'].map((id) => [
        id,
        async (scope) => {
          if (paused) {
            entered.resolve();
            await release.promise;
            return;
          }
          await submitRequired((raw, kind) => scope.submission.execute(kind, raw, kind));
        },
      ])
    )
  );
  const cancelling = deferred();
  const cancelLease = harness.driver.cancel.bind(harness.driver);
  harness.driver.cancel = (lease) => {
    cancelling.resolve();
    cancelLease(lease);
  };
  const app = createPdfImportRoutes({ server, repo, port: Number(new URL(base).port) }, harness.extra);
  const start = async (documentId: string) => {
    const response = await app.request('/api/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...job, documentId }),
    });
    assert.equal(response.status, 202);
    const snapshot = TextbookPipelineJobSnapshotSchema.parse(await response.json());
    assert.equal(snapshot.totalLessons, 2);
    return snapshot.jobId;
  };
  const stream = async (id: string) => {
    const response = await fetch(base + '/api/' + path + '/' + id + '/events', {
      signal: AbortSignal.timeout(7000),
    });
    assert(response.ok);
    const frames = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => TextbookPipelineJobSnapshotSchema.parse(JSON.parse(line.slice(5))));
    assert(
      frames.length > 0 &&
        frames.every(
          (s, i) =>
            s.userId === userId && s.jobId === id && s.doneLessons >= (frames[i - 1]?.doneLessons ?? 0)
        )
    );
    return frames.at(-1);
  };
  const success = await start(job.documentId);
  const terminal = await stream(success);
  assert(terminal?.status === 'done' && terminal.successfulLessons === 2, JSON.stringify(terminal));
  const done = TextbookPipelineJobSnapshotSchema.parse(await api(path + '/' + success + '/cancel', {}));
  assert.equal(done.status, 'done');
  assert.deepEqual(done.lessonStages, { first: 'saved', second: 'saved' });
  paused = true;
  const id = await start('desktop-paused');
  try {
    await entered.promise;
    assert.equal(await start('desktop-paused'), id);
    for (const suffix of ['', '/events', '/cancel']) {
      const response = await fetch(base + '/api/documents/other/textbook-pipeline-jobs/' + id + suffix, {
        method: suffix === '/cancel' ? 'POST' : 'GET',
        signal: AbortSignal.timeout(3000),
      });
      assert.equal(response.status, 404);
    }
    const updates = stream(id);
    const cancel = api(path + '/' + id + '/cancel', {});
    await Promise.race([
      cancelling.promise,
      cancel.then(() => {
        throw new Error('cancel did not wait for the lease');
      }),
    ]);
    assert.equal(server.pipelineJobs.get(id)?.status, 'running');
    release.resolve();
    assert.equal(TextbookPipelineJobSnapshotSchema.parse(await cancel).status, 'cancelled');
    assert.equal((await updates)?.status, 'cancelled');
  } finally {
    release.resolve();
  }
}
