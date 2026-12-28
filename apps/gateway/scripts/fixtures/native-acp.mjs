// Controlled ACP peer for the desktop and chapter gates. It may only contact the
// loopback endpoint assigned to this lease. There is no model or SDK API key.
import { strict as assert } from 'node:assert';
import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { requiredContent } from '../../src/modules/library/__tests__/textbook-pipeline-fixtures.ts';

const dir = process.env.HOME;
assert(dir && dir === process.env.PATH);
assert.equal(process.env.ACP_CUSTOM_PROVIDER_API_KEY, undefined);
assert.deepEqual(process.argv.slice(2), ['acp']);
const trace = (text) => appendFileSync(join(dir, 'trace'), text + '\n');
const send = (data) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
const reply = (id, result) => send({ id, result });
const error = (id, code = -32601) => send({ id, error: { code, message: 'private diagnostic' } });
// Tool grants must be scoped to the connection even for providers with local IDs.
const sessionId = existsSync(join(dir, 'local-ids')) ? 'session-1' : crypto.randomUUID();
const client = new Client(
  { name: 'acp-test', version: '1' },
  { versionNegotiation: { mode: { pin: '2026-07-28' } } },
);
const update = (update) => send({ method: 'session/update', params: { sessionId, update } });
const options = () => [
  {
    id: 'model',
    type: 'select',
    name: 'Model',
    category: 'model',
    currentValue: 'test-lex',
    options: [{ name: 'Test', value: 'test-lex', _meta: { private: 'internal' } }],
  },
  {
    id: 'reasoning_effort',
    type: 'select',
    name: 'Reasoning',
    category: 'thought_level',
    currentValue: 'low',
    options: [{ name: 'Low', value: 'low' }],
  },
];
let server, request, grant, tool, args;
let writes = [];
function complete(text) {
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  reply(request, { stopReason: 'end_turn' });
  request = undefined;
}
function allowNext() {
  [tool, args] = writes.shift();
  grant = crypto.randomUUID();
  send({
    id: grant,
    method: 'session/request_permission',
    params: {
      sessionId,
      toolCall: { toolCallId: grant, name: 'mcp__' + server.name + '__' + tool, title: tool, rawInput: args },
      options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }],
    },
  });
}
async function handle({ id, method, params: p, result }) {
  trace(method ?? 'permission-reply');
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: 1,
        agentCapabilities: {
          promptCapabilities: { image: true },
          mcpCapabilities: { http: !existsSync(join(dir, 'no-http')) },
          sessionCapabilities: { close: {}, delete: {} },
        },
      });
    case 'session/new': {
      if (!p.mcpServers.length) return reply(id, { sessionId, configOptions: options() });
      assert.equal(p.mcpServers.length, 1);
      server = p.mcpServers[0];
      assert.equal(server.type, 'http');
      const url = new URL(server.url);
      assert.equal(url.origin, 'http://127.0.0.1:' + url.port);
      const match = /^\/mcp\/textbook\/[\da-f]{32}\/w\/(\d+)\/[\da-f-]+$/.exec(url.pathname);
      const chat = server.name === 'lexdistill-session';
      if (chat) assert.match(url.pathname, /^\/mcp\/session\/st-[a-f0-9-]{36}$/);
      else assert(match && 'lexdistill-textbook-w' + match[1] === server.name);
      await client.connect(new StreamableHTTPClientTransport(url));
      const { tools } = await client.listTools();
      if (chat) assert(tools.some((t) => t.name === 'mistakes.list'));
      else assert(tools.some((t) => t.name === 'write_exercises'));
      return reply(id, { sessionId, configOptions: options() });
    }
    case 'session/set_config_option':
      assert(options().some((v) => v.id === p.configId && v.currentValue === p.value));
      return reply(id, { configOptions: options() });
    case 'session/prompt': {
      assert.equal(request, undefined);
      assert.equal(p.sessionId, sessionId);
      const marker = p.prompt[0].text.match(/\[\[([a-z-]+)\]\]/)?.[1] ?? 'chat';
      trace('marker ' + marker);
      request = id;
      if (marker === 'hold') {
        update({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'work', status: 'in_progress' });
        return;
      }
      if (marker === 'plugin') writes = [['mistakes.list', {}]];
      else if (marker === 'unknown') writes = [['unregistered', {}]];
      else if (['alpha', 'beta', 'gamma'].includes(marker))
        writes = Object.entries(requiredContent).map(([k, v]) => ['write_' + k, v]);
      else return complete('回复 ' + marker);
      return allowNext();
    }
    case 'session/cancel':
      assert.equal(p.sessionId, sessionId);
      reply(request, { stopReason: 'cancelled' });
      request = undefined;
      return;
    case 'session/delete':
    case 'session/close':
      assert.equal(p.sessionId, sessionId);
      return reply(id, {});
    case undefined: {
      assert.equal(id, grant);
      if (result.outcome.outcome !== 'selected') return complete('已拒绝');
      assert.equal(result.outcome.optionId, 'once');
      assert.notEqual(tool, 'unregistered');
      const response = await client.callTool({ name: tool, arguments: args });
      assert(!response.isError);
      trace('called ' + tool);
      return writes.length ? allowNext() : complete('已核对');
    }
    default:
      if (id !== undefined) return error(id);
  }
}
try {
  for await (const line of createInterface({ input: process.stdin })) await handle(JSON.parse(line));
} finally {
  await client.close();
}
