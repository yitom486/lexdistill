import { expect, it } from 'bun:test';
import { z } from 'zod';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';
import { COACH_ACTIONS, resolveSessionTools } from '../runtime/router/tool-catalog.js';

for (const codeMode of ['on', 'off'] as const) {
  it(`coach MCP (${codeMode}) limits discovery, identity, actions and UI receipts`, async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    const server = new GatewayServer(repo, undefined, memoryAcpLedgerBackend());
    const bridge = server.sessionToolBridge;
    const reads = resolveSessionTools({ userPrompt: '' }).map(name => server.toolRegistry.get(name)!);
    const userId = 'student_web_01';
    const { token } = bridge.create(userId, 'ws:coach', reads, { discoverTools: true, codeMode });
    const http = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: req => bridge.handleRequest(token, req) });
    const client = new Client({ name: 'coach-test', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const invoke = (name: string, args: Record<string, unknown> = {}) => call('tools.execute', { name, args });
    try {
      expect(bridge.canRequestTool(token, 'tools.execute')).toBe(false);
      await client.connect(new StreamableHTTPClientTransport(http.url));
      const { tools } = await client.listTools();
      const wrappers = ['tools.search', 'tools.describe', 'tools.execute'];
      if (codeMode === 'on') wrappers.push('codemode');
      expect(tools.map(t => t.name).sort()).toEqual(wrappers.sort());
      expect(JSON.stringify(tools).length).toBeLessThan(4000);
      for (const name of wrappers) expect(bridge.canRequestTool(token, name)).toBe(true);
      expect(bridge.canRequestTool(token, 'flashcards.review')).toBe(false);
      const all = JSON.stringify((await call('tools.search', {})).content);
      expect(all).toContain('flashcards.review');
      expect(all).not.toContain('tutor_current_question');
      for (const name of [...reads.map(r => r.name), ...COACH_ACTIONS]) {
        const response = await call('tools.describe', { name });
        const [{ text }] = z.tuple([z.object({ text: z.string() })]).parse(response.content);
        const { inputSchema } = z.object({ inputSchema: z.object({ properties: z.record(z.unknown()) }) })
          .parse(JSON.parse(text));
        expect(Object.keys(inputSchema.properties)).not.toContain('userId');
        expect(Object.keys(inputSchema.properties)).not.toContain('tts');
      }
      expect((await call('tools.describe', { name: 'learning.submit_grade' })).isError).toBe(true);
      expect((await invoke('library.propose_toc')).isError).toBe(true);
      const read = (args: object) => codeMode === 'on'
        ? call('codemode', { code: `return await tools["mistakes.list"](${JSON.stringify(args)})` })
        : invoke('mistakes.list', { ...args });
      expect((await read({})).isError).toBeFalsy();
      expect((await read({ userId: 'other' })).isError).toBe(true);
      if (codeMode === 'on') {
        expect((await call('codemode', { code: 'return await tools["ui.navigate"]({target:"CARDS"})' })).isError).toBe(true);
      }
      if (codeMode === 'on') {
        expect((await call('codemode', { code: 'return await tools["learning.news"]({language:"en",topic:"world"})' })).isError).toBe(true);
      }
      const navigate = () => invoke('ui.navigate', { target: 'CARDS' });
      expect((await navigate()).isError).toBe(true);
      const approvals: string[] = [];
      let accept = false;
      let delivered = 0;
      const close = server.turnActions.bind('ws:coach', 'ws', async name => {
        approvals.push(name);
        return accept;
      }, receipt => {
        delivered++;
        expect(server.turnActions.settle('other', { ...receipt, ok: true })).toBe(false);
        expect(server.turnActions.settle('ws', { ...receipt, toolName: 'ui.present', ok: true })).toBe(false);
        expect(server.turnActions.settle('ws', { ...receipt, ok: delivered === 1 })).toBe(true);
        expect(server.turnActions.settle('ws', { ...receipt, ok: true })).toBe(false);
      });
      expect((await invoke('ui.present', { surface: 'quiz' })).isError).toBe(true);
      expect((await navigate()).isError).toBe(true);
      expect((await invoke('learning.news', { language: 'en', topic: 'world' })).isError).toBe(true);
      expect(approvals).toEqual(['ui.navigate', 'learning.news']);
      expect(delivered).toBe(0);
      accept = true;
      expect((await navigate()).isError).toBeFalsy();
      expect((await navigate()).isError).toBe(true);
      expect(delivered).toBe(2);

      const result = codeMode === 'on'
        ? await call('codemode', { code: 'return await tools["flashcards.due"]({limit:1})' })
        : await invoke('flashcards.due', { limit: 1 });
      const [{ text }] = z.tuple([z.object({ text: z.string() })]).parse(result.content);
      const [card] = z.tuple([z.object({ id: z.string(), dueAt: z.string() })]).parse(JSON.parse(text));
      const review = () => invoke('flashcards.review', { cardId: card.id, rating: 'GOOD', expectedDueAt: card.dueAt });
      accept = false;
      expect((await review()).isError).toBe(true);
      accept = true;
      expect((await review()).isError).toBeFalsy();
      expect((await review()).isError).toBe(true);
      close();
      expect((await navigate()).isError).toBe(true);
    } finally {
      await client.close();
      await bridge.revokeAndDrain(token);
      await http.stop(true);
      await server.telemetry.shutdown();
      repo.getRawDb().close();
    }
    expect(bridge.canRequestTool(token, 'tools.execute')).toBe(false);
  });
}
