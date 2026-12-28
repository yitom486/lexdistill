import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { SqliteQuestionGenerationRepository } from '@lexdistill/storage-sqlite';
import { TextbookExerciseAttemptSchema } from '@lexdistill/protocol';
import { config } from './question-generation.fixtures.js';
import { GenerationTaskService } from '../modules/question-generation/service.js';
import { runGenerationTask } from '../modules/question-generation/runner.js';
import { createTextbookPracticeRoutes } from '../modules/practice/http/textbook-practice-routes.js';
import { host, userId, withAgent } from './fixtures/desktop-agent.js';
import { extractTocWithLlm } from '../modules/library/application/toc-extractor.js';
import { LibraryProposeTocTool } from '../modules/library/tools/library-propose-toc-tool.js';
import { LearningAssessTool } from '../modules/practice/tools/learning-assess-tool.js';

describe.skipIf(!host)('Desktop model tasks', () => {
  it(
    'accepts only the registered outline tool after the local MCP handshake',
    () =>
      withAgent(async ({ gateway, trace, dir }) => {
        const proposalTool = gateway.toolRegistry.get('library.propose_toc');
        if (!(proposalTool instanceof LibraryProposeTocTool)) throw new Error('No outline tool');
        const { adapter } = gateway.resolveBatchAdapter('codex-native', 'toc');
        const result = await extractTocWithLlm({
          userId,
          title: 'Textbook',
          language: 'ja',
          model: 'test-lex',
          effort: 'low',
          adapter,
          proposalTool,
          pdfFile: { path: '0.pdf', pageCount: 2, originalPages: [1, 2], workingDirectory: dir, images: [] },
          fileAccess: 'embedded-text',
          embeddedText: [{ originalPage: 1, text: '[[outline]] 第一課 あいさつ' }],
          attachments: [{ png: new Uint8Array([1, 2, 3]), label: 'Page 2' }],
        });
        if (!result.ok) throw result.error;
        expect(result.value).toMatchObject({
          tocEndPage: 2,
          entries: [{ title: '第一課', level: 'lesson', startPage: 1 }],
        });
        expect(trace().match(/called library\.propose_toc/g)).toHaveLength(1);
        expect(trace().match(/turn\/start/g)).toHaveLength(1);
        expect(trace()).toContain('eof');
      }),
    20000,
  );

  it(
    'observes cancellation while opening the outline session',
    () =>
      withAgent(async ({ gateway, trace, dir }) => {
        const proposalTool = gateway.toolRegistry.get('library.propose_toc');
        if (!(proposalTool instanceof LibraryProposeTocTool)) throw new Error('No outline tool');
        writeFileSync(join(dir, 'silent'), '');
        const controller = new AbortController();
        const running = extractTocWithLlm({
          userId,
          signal: controller.signal,
          proposalTool,
          adapter: gateway.agentAdapter,
          pdfFile: { path: '0.pdf', pageCount: 1, originalPages: [1], workingDirectory: dir, images: [] },
          fileAccess: 'embedded-text',
          embeddedText: [{ originalPage: 1, text: '[[private]]' }],
        });
        const until = Date.now() + 4000;
        while (Date.now() < until && !trace().includes('silent ')) await Bun.sleep(10);
        const pid = Number(/silent (\d+)/.exec(trace())?.[1]);
        expect(pid).toBeGreaterThan(1);
        controller.abort();
        expect(await running).toMatchObject({ ok: false, error: { code: 'E_CANCELLED' } });
        expect(() => process.kill(pid, 0)).toThrow();
        expect(trace()).not.toContain('turn/start');
      }),
    15000,
  );
  it(
    'builds a paper with ordered tool receipts and removes the six aliases',
    () =>
      withAgent(async ({ gateway, repo, trace }) => {
        const repository = new SqliteQuestionGenerationRepository(repo.getRawDb());
        const service = new GenerationTaskService({ repository });
        const task = service.createTask({
          userId,
          sessionId: 'test',
          turnId: 'test',
          objective: '[[generate]]',
          config: { ...config, modelId: 'test-lex' },
          runLimits: { maxModelRounds: 12, maxRepairAttempts: 1, maxDurationMs: 15000 },
        });
        const request = {
          userId,
          taskId: task.taskId,
          acp: { adapter: gateway.agentAdapter, toolRegistry: gateway.toolRegistry },
        };
        let audio = 0;
        const renderer = {
          async render() {
            audio++;
            return { bytes: new Uint8Array([9, 9]), mimeType: 'audio/wav' };
          },
        };
        const result = await runGenerationTask(service, repository, renderer, request);
        expect(result).toMatchObject({ status: 'COMPLETED', toolCalls: 4, failedCalls: 0 });
        expect(audio).toBe(1);
        expect(service.queryTask(userId, task.taskId).status).toBe('COMPLETED');
        expect(repository.readTaskPaper(userId, task.taskId, result.paperId).items).toHaveLength(2);
        await expect(runGenerationTask(service, repository, renderer, request)).rejects.toMatchObject({
          code: 'E_GENERATION_INACTIVE',
        });
        expect(trace().match(/turn\/start/g)).toHaveLength(1);
        expect(gateway.toolRegistry.list().filter((t) => t.name.startsWith('generation.'))).toHaveLength(0);
      }),
    20000,
  );

  for (const mode of ['hold', 'race'])
    it(
      'waits for a confirmed generation stop (' + mode + ')',
      () =>
        withAgent(async ({ gateway, repo, trace }) => {
          const repository = new SqliteQuestionGenerationRepository(repo.getRawDb());
          const service = new GenerationTaskService({ repository });
          const task = service.createTask({
            userId,
            sessionId: 'test',
            turnId: 'test',
            objective: '[[' + mode + ']]',
            config: { ...config, modelId: 'test-lex' },
            runLimits: { maxModelRounds: 12, maxRepairAttempts: 1, maxDurationMs: 15000 },
          });
          const request = {
            userId,
            taskId: task.taskId,
            acp: { adapter: gateway.agentAdapter, toolRegistry: gateway.toolRegistry },
          };
          const running = runGenerationTask(service, repository, undefined, request).catch((e) => e);
          const deadline = Date.now() + 5000;
          while (!trace().includes('turn/start') && Date.now() < deadline) await Bun.sleep(10);
          const cancelled = await service.cancelTask(userId, task.taskId).catch((e) => e);
          if (mode === 'hold') {
            expect(await running).toMatchObject({ code: 'E_GENERATION_CANCELLED' });
            expect(cancelled.status).toBe('CANCELLED');
          } else {
            expect(await running).toMatchObject({ code: 'E_ACP_CLOSE' });
            expect(cancelled).toMatchObject({ code: 'E_ACP_CLOSE' });
          }
          expect(service.hasOwner(task.taskId)).toBeFalse();
          expect(trace().match(/turn\/interrupt/g)).toHaveLength(1);
          expect(trace()).not.toContain('called ');
          const pid = Number(/running (\d+)/.exec(trace())?.[1]);
          expect(pid).toBeGreaterThan(1);
          expect(() => process.kill(pid, 0)).toThrow();
          expect(repository.listTaskPapers(userId, task.taskId)).toHaveLength(0);
          expect(gateway.toolRegistry.list().some((t) => t.name.startsWith('generation.'))).toBeFalse();
        }),
      20000,
    );
  it(
    'accepts a scoped writing grade once and replays the saved answer without a new turn',
    () =>
      withAgent(async ({ gateway, repo, trace }) => {
        const documentId = 'book',
          chapterId = 'chapter';
        await repo.seedTextbookTocSkeleton({
          userId,
          documentId,
          title: 'Book',
          language: 'ja',
          entries: [{ id: chapterId, title: 'Introductions', level: 'lesson', startPage: 1 }],
        });
        const seeded = await repo.writeTextbookContent({ userId, documentId, chapterId }, 'exercises', {
          items: [
            {
              type: 'WRITING',
              prompt: 'Introduce yourself [[written]]',
              gradingNotes: 'Identity and coherence',
              difficultyTier: 3,
              difficultyReason: 'Coherent short paragraph',
            },
          ],
        });
        if (!seeded.ok) throw seeded.error;
        const exercise = repo
          .getRawDb()
          .query<{ id: string }, []>('SELECT id FROM textbook_exercise_items')
          .get();
        if (!exercise) throw new Error('missing exercise');
        const app = createTextbookPracticeRoutes({ repo, server: gateway, port: 0 });
        const input = {
          requestId: crypto.randomUUID(),
          documentId,
          chapterId,
          exerciseId: exercise.id,
          answer: 'わたしは李です。',
          model: 'test-lex',
          effort: 'low',
        };
        const submit = async () => {
          const response = await app.request('/api/textbook-practice/' + userId + '/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          });
          return TextbookExerciseAttemptSchema.parse(await response.json());
        };
        const first = await submit();
        expect(first).toMatchObject({ status: 'GRADED', grading: { score: 88 }, answer: input.answer });
        expect(await submit()).toEqual(first);
        expect(trace().match(/turn\/start/g)).toHaveLength(1);
        expect(trace()).not.toContain('turn/interrupt');
        expect(
          gateway.toolRegistry.list().some((t) => t.name.startsWith('learning.submit_grade.')),
        ).toBeFalse();
      }),
    20000,
  );
  it(
    'only caches complete examples and aligns reordered grades from temporary isolated sessions',
    () =>
      withAgent(async ({ gateway, repo, trace }) => {
        const input = { language: 'en', headword: 'water', meanings: ['[[examples]]'] };
        const examples = await repo.getTermExamples(input, gateway.agentAdapter);
        if (!examples.ok) throw examples.error;
        expect(examples.value).toMatchObject([{ sentence: 'I drink water.', cached: false }]);
        expect(await repo.getTermExamples(input, gateway.agentAdapter)).toMatchObject({
          ok: true,
          value: [{ sentence: 'I drink water.', cached: true }],
        });
        const tool = new LearningAssessTool(repo, gateway.agentAdapter);
        const question = { language: 'en' as const, userSubmission: 'I am.', standardAnswer: 'I am.' };
        const result = await tool.execute(
          {
            mode: 'ai',
            action: 'grade_batch',
            items: [
              { ...question, itemId: 'first', prompt: '[[batch-grade]]' },
              { ...question, itemId: 'second', prompt: 'second question' },
            ],
          },
          { userId, sessionId: 'batch' },
        );
        expect(result).toMatchObject({
          ok: true,
          value: {
            results: [
              { itemId: 'first', grading: { score: 81, source: 'ai' } },
              { itemId: 'second', grading: { score: 63, source: 'ai' } },
            ],
          },
        });
        expect(trace().match(/turn\/start/g)).toHaveLength(2);
        expect(trace().match(/eof/g)).toHaveLength(2);
        expect(trace()).not.toMatch(/thread\/resume|listed |called /);
      }),
    20000,
  );
});
