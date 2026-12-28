import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import { executeTextbookPipeline } from '../application/textbook-pipeline.js';
import { TextbookMcpRegistry } from '../mcp/textbook-mcp-server.js';
import { createTextbookMcpRoutes } from '../mcp/textbook-mcp-routes.js';

// Manual live test. No PDF or learner data. Reopening a ready lesson must not start a second worker.
const mode = process.env['LEXDISTILL_LUNA_PROBE'];
const pair = mode === 'chapter-pair';
const cancel = mode === 'chapter-cancel';
it.skipIf(!pair && !cancel && mode !== 'chapter')('native Luna verifies chapter receipts and isolation', async () => {
  const cwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), 'lexdistill-chapter-'));
  const dbPath = join(dir, 'chapter.db');
  let repo = new DrizzleLearnerRepository(dbPath);
  const calls: string[] = [];
  let stoppedAt = 0;
  const controller = new AbortController();
  const mcpRegistry = new TextbookMcpRegistry({ repo, onToolCall: event => {
    calls.push(event.tool);
    if (cancel && !controller.signal.aborted) {
      stoppedAt = Date.now();
      controller.abort();
    }
  } });
  const routes = createTextbookMcpRoutes(mcpRegistry);
  const endpoints = new Set<string>();
  let retiredStatus: number | undefined;
  let discoveries = 0;
  const deletions: number[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 180,
    async fetch(req) {
      if (endpoints.size === 1 && !endpoints.has(req.url)) {
        retiredStatus = (await routes.request([...endpoints][0]!)).status;
      }
      endpoints.add(req.url);
      if (req.method === 'POST' && (await req.clone().json() as { method?: string }).method === 'tools/list') {
        discoveries++;
      }
      const response = await routes.fetch(req);
      if (req.method === 'DELETE') deletions.push(response.status);
      return response;
    },
  });
  const timer = setTimeout(() => controller.abort(), pair ? 230_000 : 150_000);
  try {
    process.chdir(dir);
    const input = {
      userId: 'probe', documentId: 'synthetic', title: '日语入门', language: 'ja',
      runtimeId: 'codex-native', model: 'gpt-6-luna', effort: 'low', poolSize: 1, modelRetries: 0,
      mcpRegistry, gatewayBaseUrl: server.url.origin, signal: controller.signal,
      tocEntries: [{ id: 'lesson', title: '第一课 方向', startPage: 1, level: 'lesson' as const }],
      lessonJobs: [{ lessonId: 'lesson', text: [
        '词汇：学校（がっこう）学校。行く（いく）去。',
        '语法：助词へ接地点名词，表示移动的方向，读作え。',
        '例句：学校へ行きます。去学校。',
        '练习：表示去学校的方向应选哪个助词？ 学校（　）行きます。 A. へ B. を。正确答案为へ。',
      ].join('\n') }],
    };
    if (pair) {
      input.tocEntries.push({ id: 'second', title: '第二课 宾语', startPage: 2, level: 'lesson' });
      input.lessonJobs.push({ lessonId: 'second', text: [
        '词汇：林檎（りんご）苹果。食べる（たべる）吃。',
        '语法：助词を接在宾语后，表示动作直接作用的对象。',
        '例句：林檎を食べます。吃苹果。',
        '练习：指明吃的对象，用什么助词？ 林檎（　）食べます。 A. を B. へ。正确答案为を。',
      ].join('\n') });
    }
    const start = Date.now();
    const result = await executeTextbookPipeline(repo, input);
    const stats = await repo.getTextbookAssetStats(input.documentId, input.userId);
    const lesson = stats.ok && stats.value.lessonDetails[0];
    console.info('live chapter', { ms: Date.now() - start, discoveries, calls, deletions,
      outcome: result.ok ? result.value.task.status : result.error.code,
      counts: lesson && [lesson.vocabCount, lesson.grammarCount, lesson.exerciseCount] });
    if (cancel) {
      console.info('chapter cancellation to pipeline exit (ms)', Date.now() - stoppedAt);
      expect(calls.length).toBeGreaterThan(0);
      expect(!result.ok && result.error.code).toBe('E_CANCELLED');
      expect(endpoints.size).toBe(1);
      for (const endpoint of endpoints) expect((await routes.request(endpoint)).status).toBe(404);
      repo.getRawDb().close();
      repo = new DrizzleLearnerRepository(dbPath);
      expect(repo.getRawDb().query('SELECT state, attempts FROM textbook_chapter_requests').all())
        .toEqual([{ state: 'settled', attempts: 1 }]);
      const after = await repo.getTextbookAssetStats(input.documentId, input.userId);
      expect(after.ok && after.value.lessonDetails.every(row => row.status !== 'ready' &&
        !row.vocabCount && !row.grammarCount && !row.exerciseCount && !row.hasPassage)).toBe(true);
      return;
    }
    expect(result.ok && result.value.allLessonsReady).toBe(true);
    expect(lesson && lesson.status === 'ready' && lesson.vocabCount > 0 &&
      lesson.grammarCount > 0 && lesson.exerciseCount > 0).toBe(true);
    for (const tool of ['write_grammar', 'write_vocabulary', 'write_exercises']) expect(calls).toContain(tool);
    const expected = input.tocEntries.length;
    expect(discoveries).toBe(expected);
    expect(endpoints.size).toBe(expected);
    for (const endpoint of endpoints) expect((await routes.request(endpoint)).status).toBe(404);
    if (pair) {
      expect(retiredStatus).toBe(404);
      expect(stats.ok && stats.value.lessonDetails.every(row => row.status === 'ready' &&
        row.vocabCount > 0 && row.grammarCount > 0 && row.exerciseCount > 0)).toBe(true);
      const refs = repo.getRawDb().query(`SELECT chapter_id, word FROM textbook_vocabulary v
        JOIN global_vocabulary g ON g.id = v.vocabulary_id WHERE word IN ('学校','林檎') ORDER BY chapter_id`).all();
      expect(refs).toEqual([{ chapter_id: 'lesson', word: '学校' }, { chapter_id: 'second', word: '林檎' }]);
    }
    const count = calls.length;
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(dbPath);
    expect(repo.getRawDb().query('SELECT state, attempts FROM textbook_chapter_requests').all())
      .toEqual(input.lessonJobs.map(() => ({ state: 'committed', attempts: 1 })));
    const again = await executeTextbookPipeline(repo, { ...input, mcpRegistry: new TextbookMcpRegistry({ repo }) });
    expect(again.ok && again.value.allLessonsReady).toBe(true);
    expect(calls).toHaveLength(count);
    expect(discoveries).toBe(expected);
    const after = await repo.getTextbookAssetStats(input.documentId, input.userId);
    expect(after.ok && after.value.lessonDetails).toEqual(stats.ok && stats.value.lessonDetails);
    expect(deletions).toEqual(input.lessonJobs.map(() => 200));
  } finally {
    clearTimeout(timer);
    controller.abort();
    process.chdir(cwd);
    await server.stop(true);
    repo.getRawDb().close();
    await rm(dir, { force: true, recursive: true });
  }
}, pair ? 260_000 : 190_000);
