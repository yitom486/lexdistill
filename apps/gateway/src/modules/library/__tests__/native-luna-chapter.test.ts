import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import { executeTextbookPipeline } from '../application/textbook-pipeline.js';
import { TextbookMcpRegistry } from '../mcp/textbook-mcp-server.js';
import { createTextbookMcpRoutes } from '../mcp/textbook-mcp-routes.js';

// Manual live test. No PDF or learner data. Reopening a ready lesson must not start a second worker.
it.skipIf(process.env['LEXDISTILL_LUNA_PROBE'] !== 'chapter')('native Luna commits a synthetic lesson once', async () => {
  const cwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), 'lexdistill-chapter-'));
  const dbPath = join(dir, 'chapter.db');
  let repo = new DrizzleLearnerRepository(dbPath);
  const calls: string[] = [];
  const mcpRegistry = new TextbookMcpRegistry({ repo, onToolCall: event => calls.push(event.tool) });
  const routes = createTextbookMcpRoutes(mcpRegistry);
  let endpoint: string | undefined;
  let discoveries = 0;
  const deletions: number[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 180,
    async fetch(req) {
      endpoint = req.url;
      if (req.method === 'POST' && (await req.clone().json() as { method?: string }).method === 'tools/list') {
        discoveries++;
      }
      const response = await routes.fetch(req);
      if (req.method === 'DELETE') deletions.push(response.status);
      return response;
    },
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150_000);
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
    const start = Date.now();
    const result = await executeTextbookPipeline(repo, input);
    const stats = await repo.getTextbookAssetStats(input.documentId);
    const lesson = stats.ok && stats.value.lessonDetails[0];
    console.info('live chapter', { ms: Date.now() - start, discoveries, calls, deletions,
      outcome: result.ok ? result.value.task.status : result.error.code,
      counts: lesson && [lesson.vocabCount, lesson.grammarCount, lesson.exerciseCount] });
    expect(result.ok && result.value.allLessonsReady).toBe(true);
    expect(lesson && lesson.status === 'ready' && lesson.vocabCount > 0 &&
      lesson.grammarCount > 0 && lesson.exerciseCount > 0).toBe(true);
    for (const tool of ['write_grammar', 'write_vocabulary', 'write_exercises']) expect(calls).toContain(tool);
    expect(discoveries).toBe(1);
    expect(!!endpoint).toBe(true);
    expect((await routes.request(endpoint!)).status).toBe(404);
    const count = calls.length;
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(dbPath);
    expect(repo.getRawDb().query('SELECT state, attempts FROM textbook_chapter_requests').all())
      .toEqual([{ state: 'committed', attempts: 1 }]);
    const again = await executeTextbookPipeline(repo, { ...input, mcpRegistry: new TextbookMcpRegistry({ repo }) });
    expect(again.ok && again.value.allLessonsReady).toBe(true);
    expect(calls).toHaveLength(count);
    expect(discoveries).toBe(1);
    const after = await repo.getTextbookAssetStats(input.documentId);
    expect(after.ok && after.value.lessonDetails).toEqual(stats.ok && stats.value.lessonDetails);
    expect(deletions).toEqual([200]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    process.chdir(cwd);
    await server.stop(true);
    repo.getRawDb().close();
    await rm(dir, { force: true, recursive: true });
  }
}, 190_000);
