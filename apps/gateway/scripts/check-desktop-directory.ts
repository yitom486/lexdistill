import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { unlink } from 'node:fs/promises';
import { z } from 'zod';
import { PDFDocument } from 'pdf-lib';
import { SmartOutlineSchema, TocEntrySchema } from '@lexdistill/document-model';
import type { AgentAdapter, AgentSession } from '@lexdistill/agent-runtime';
import { ok } from '@lexdistill/shared';
import { userId } from './desktop-fixture-api.js';

export async function checkDesktopDirectory() {
  const { drizzleRepo: repo, gatewayServer } = await import('../src/index.js');
  const { GatewayServer } = await import('../src/runtime/gateway-runtime.js');
  const { createPdfImportRoutes } = await import('../src/modules/library/http/pdf-import-routes.js');
  const { testRuntimeDir } = await import('../src/modules/library/__tests__/pdf-test-runtime.js');
  const native = gatewayServer.nativeDirectory;
  assert(native);
  assert.deepEqual(await native.pages(50, 33), [31, 32, 33, 34, 35, 36, 37]);
  assert.equal((await native.pages(40, null)).length, 30);
  await assert.rejects(native.pages(10, null, [8, 9, 10, 11]));
  const database = process.env.LEXDISTILL_DB;
  assert(database && process.env.NODE_ENV === 'test');
  const filePath = join(dirname(database), 'toc-test.pdf');
  const old = process.env.LEXDISTILL_PDF_RUNTIME_DIR;
  process.env.LEXDISTILL_PDF_RUNTIME_DIR = testRuntimeDir();
  const lessons = [
    { level: 'lesson', title: 'Lesson One', startPage: 1, endPage: 2 },
    { level: 'lesson', title: 'Lesson Two', startPage: 3 },
  ];
  let proposal: unknown = { entries: lessons, tocEndPage: 1 };
  let closed = 0;
  const adapter: AgentAdapter = {
    id: 'fixture-toc',
    name: 'fixture-toc',
    supportsLocalFileInput: () => true,
    createSession: async ({ tools, sessionId, userId }) => {
      const session: AgentSession = {
        sessionId,
        async *send() {
          const tool = tools?.[0];
          assert(tool);
          const result = await tool.execute(proposal, { sessionId, userId });
          if (!result.ok) {
            yield { type: 'ERROR', error: result.error };
            return;
          }
          yield { type: 'COMPLETED' };
        },
        interrupt: async () => ok(undefined),
        submitApproval: async () => ok(undefined),
        submitToolResult: async () => ok(undefined),
        steer: async () => ok(undefined),
        close: async () => {
          closed++;
          return ok(undefined);
        },
      };
      return ok(session);
    },
    resumeSession: async () => {
      throw new Error('unexpected resume');
    },
  };
  const server = new GatewayServer(repo, adapter);
  server.nativeDirectory = native;
  server.resolveBatchAdapter = () => ({ adapter, batchLane: null });
  const app = createPdfImportRoutes({ repo, server, port: 0 });
  const body = async (smart: boolean, extra: object = {}) => {
    const response = await app.request(
      '/api/documents/' + userId + '/extract-toc-llm' + (smart ? '?smart=1' : ''),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ filePath, ...extra }),
      }
    );
    const data: unknown = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data).slice(0, 250));
    return z.object({ entries: z.array(TocEntrySchema), smart: SmartOutlineSchema.optional() }).parse(data);
  };
  const create = async (heading: string) => {
    const pdf = await PDFDocument.create();
    for (const line of [
      'Contents\nLesson One .... 1\nLesson Two .... 3',
      'Lesson One\nText',
      'Practice',
      heading,
    ])
      pdf.addPage().drawText(line, { x: 20, y: 700, size: 16 });
    await Bun.write(filePath, await pdf.save());
  };
  try {
    await create('Lesson Two');
    const accepted = await body(true);
    assert(accepted.smart?.kind === 'ready', JSON.stringify(accepted.smart));
    assert.deepEqual(
      accepted.smart.entries.map((e) => [e.startPage, e.endPage]),
      [
        [2, 3],
        [4, 4],
      ]
    );
    assert.deepEqual(
      accepted.entries.map((e) => e.startPage),
      [1, 3]
    );
    proposal = { entries: lessons, tocEndPage: 1, pageOffset: -2 };
    assert.equal((await body(true)).smart?.kind, 'review');
    proposal = { entries: lessons, tocEndPage: 1 };
    await create('Unexpected heading');
    assert.equal((await body(true)).smart?.kind, 'review');
    proposal = {
      entries: [
        { level: 'unit', title: 'Unit', startPage: 1 },
        { ...lessons[0], parentIndex: 0 },
      ],
      tocEndPage: 1,
    };
    const draft = await body(false, { startPage: 1, endPage: 1 });
    assert.equal(draft.entries[1]?.parentId, 'toc-1');
    assert.equal(draft.smart, undefined);
    assert.equal(closed, 4);
  } finally {
    await server.activeTurns.shutdown();
    await server.acpAdapterPool.closeAll();
    await server.telemetry.shutdown();
    if (old === undefined) delete process.env.LEXDISTILL_PDF_RUNTIME_DIR;
    else process.env.LEXDISTILL_PDF_RUNTIME_DIR = old;
    await unlink(filePath);
  }
}
