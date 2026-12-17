// bun apps/gateway/src/modules/library/__tests__/chapter-soak.ts [chapters] [slots] [delay-ms]
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpClient } from '@yitom/acp-client';
import { AcpChapterDriver } from '../../../infrastructure/acp/chapter-driver.js';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import { executeTextbookPipeline } from '../application/textbook-pipeline.js';
import { buildTextbookWorkerMcpServer } from '../mcp/textbook-mcp-catalog.js';
import { createTextbookMcpRoutes } from '../mcp/textbook-mcp-routes.js';
import { TextbookMcpRegistry } from '../mcp/textbook-mcp-server.js';

function numberArg(index: number, fallback: number, min: number, max: number) {
  const value = Number(process.argv[index] ?? fallback);
  assert(Number.isInteger(value) && value >= min && value <= max);
  return value;
}
const count = numberArg(2, 120, 1, 2000);
const slots = numberArg(3, Math.min(count, 3), 1, Math.min(count, 16));
const delay = numberArg(4, 0, 0, 45000);
const cwd = await mkdtemp(join(tmpdir(), 'lex-chapter-soak-'));
const file = join(cwd, 'soak.db');
const journal = join(cwd, 'peer.log');
let repo = new DrizzleLearnerRepository(file);
let task: ReturnType<TextbookMcpRegistry['createTask']>;
class Registry extends TextbookMcpRegistry {
  override createTask(...args: Parameters<TextbookMcpRegistry['createTask']>) {
    task = super.createTask(...args);
    return task;
  }
}
const registry = new Registry({ repo });
const routes = createTextbookMcpRoutes(registry);
const endpoints = new Set<string>();
const app = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    endpoints.add(req.url);
    return routes.fetch(req);
  },
});
const start = performance.now();
const abort = new AbortController();
const timer = setTimeout(() => abort.abort(), 90_000 + Math.ceil(count / slots) * (delay + 2000));
const rss: number[] = [];
let driver: AcpChapterDriver | undefined;
try {
  driver = await AcpChapterDriver.open(
    {
      cwd,
      poolSize: slots,
      mcpServersForWorker: async (index, renew) => {
        const path = renew ? await registry.renewWorker(task.taskToken, index) : task.workerPaths[index]!;
        return [buildTextbookWorkerMcpServer(index, app.url.origin, path)];
      },
    },
    async (_id, workspaceRoot, callbacks) =>
      new AcpClient({
        runtime: {
          id: 'fixture',
          name: 'local',
          description: '',
          requiredEnvKeys: [],
          command: process.execPath,
          args: [join(import.meta.dir, 'chapter-soak-engine.ts'), app.url.origin, journal, String(delay)],
        },
        workspaceRoot,
        callbacks: callbacks ?? {},
        requestTimeoutMs: 15_000,
      }),
  );
  const tocEntries = Array.from({ length: count }, (_, i) => ({
    id: 'c' + i,
    title: '第' + (i + 1) + '课',
    level: 'lesson' as const,
    startPage: i + 1,
  }));
  const input = {
    documentId: 'soak',
    userId: 'test',
    language: 'ja',
    title: '合成教材',
    poolSize: slots,
    modelRetries: 0,
    tocEntries,
    lessonJobs: tocEntries.map(({ id }, i) => ({ lessonId: id, text: 'sample-chapter-' + i })),
    signal: abort.signal,
    gatewayBaseUrl: app.url.origin,
  };
  const result = await executeTextbookPipeline(repo, {
    ...input,
    mcpRegistry: registry,
    poolDriver: driver,
    onProgress: event => {
      if (event.stage === 'saved') rss.push(process.memoryUsage.rss());
    },
  });
  if (!result.ok) throw result.error;
  assert(result.value.allLessonsReady, result.value.errors[0]?.error);
  assert.equal(result.value.successfulLessons, count);
  assert.equal(driver.status().active, 0);
  assert.equal(endpoints.size, count);
  for (const url of endpoints) assert.equal((await routes.request(url)).status, 404);
  repo.getRawDb().close();
  repo = new DrizzleLearnerRepository(file);
  const db = repo.getRawDb();
  assert.equal(
    db.query("SELECT 1 FROM textbook_chapter_requests WHERE state='committed' AND attempts=1").all().length,
    count,
  );
  const rows = db
    .query<{ chapter_id: string; text: string }, []>('SELECT chapter_id,text FROM textbook_articles')
    .all();
  assert.equal(rows.length, count);
  for (const row of rows) assert.equal(row.text, 'sample-chapter-' + row.chapter_id.slice(1));
  assert.deepEqual(db.query('PRAGMA integrity_check').get(), { integrity_check: 'ok' });
  assert.deepEqual(db.query('PRAGMA foreign_key_check').all(), []);
  const again = await executeTextbookPipeline(repo, {
    ...input,
    mcpRegistry: new TextbookMcpRegistry({ repo }),
    poolDriver: driver,
  });
  assert(again.ok && again.value.allLessonsReady);
  const events = (await readFile(journal, 'utf8'))
    .trim()
    .split('\n')
    .map(
      line =>
        JSON.parse(line) as {
          event: string;
          active: number;
          rss: number;
        },
    );
  for (const name of ['connect', 'open', 'ask', 'close', 'error']) {
    assert.equal(
      events.filter(e => e.event === name).length,
      name === 'connect' ? 1 : name === 'error' ? 0 : count,
      name,
    );
  }
  const peak = Math.max(...events.map(e => e.active));
  assert(peak <= slots);
  assert.equal(events.at(-1)?.active, 0);
  const sample = (values: number[]) => {
    assert.equal(values.length, count);
    return [values[0]!, values[Math.floor(count / 2)]!, Math.max(...values), values.at(-1)!].map(v =>
      Math.round(v / 1048576),
    );
  };
  console.info(
    JSON.stringify({
      count,
      slots,
      delay,
      peak,
      ms: Math.round(performance.now() - start),
      gatewayRssMiB: sample(rss),
      peerRssMiB: sample(events.filter(e => e.event === 'close').map(e => e.rss)),
      integrity: 'ok',
      replay: 0,
    }),
  );
} finally {
  clearTimeout(timer);
  abort.abort();
  await driver?.close();
  await app.stop(true);
  repo.getRawDb().close();
  await rm(cwd, { recursive: true, force: true });
}
