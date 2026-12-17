// Local ACP peer for the opt-in chapter soak. Only the prompt response is synthetic.
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [origin, journal, delay] = process.argv.slice(2);
if (!origin || !journal || !delay) throw new Error('Run through chapter-soak.ts');
const sessions = new Map<string, { client: Client; transport: StreamableHTTPClientTransport }>();
let seq = 0;
function record(event: string) {
  appendFileSync(
    journal!,
    JSON.stringify({ event, active: sessions.size, rss: process.memoryUsage.rss() }) + '\n',
  );
}
function send(body: object) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n');
}
async function handle(raw: string) {
  const { id, method, params } = JSON.parse(raw);
  const reply = (result: object) => send({ id, result });
  if (id === undefined) return;
  try {
    if (method === 'initialize') {
      record('connect');
      return reply({
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } },
      });
    }
    if (method === 'session/new') {
      const url = new URL(params.mcpServers[0].url);
      if (url.origin !== origin || url.hostname !== '127.0.0.1') throw new Error('Unexpected destination');
      const client = new Client({ name: 'local-chapter-soak', version: '1' });
      const transport = new StreamableHTTPClientTransport(url);
      const sessionId = 's' + ++seq;
      sessions.set(sessionId, { client, transport });
      // The SDK's optional Transport.sessionId and its pre-initialization getter differ under exactOptionalPropertyTypes.
      await client.connect(transport as Parameters<Client['connect']>[0]);
      const list = await client.listTools();
      if (list.tools.length !== 11 || !list.tools.some(tool => tool.name === 'write_articles'))
        throw new Error('Missing tools');
      record('open');
      return reply({ sessionId });
    }
    const session = sessions.get(params.sessionId);
    if (!session) throw new Error('Unknown session');
    if (method === 'session/prompt') {
      const marker = /sample-chapter-\d+/.exec(params.prompt[0].text)?.[0];
      if (!marker) throw new Error('Unknown synthetic prompt');
      record('ask');
      if (Number(delay)) await Bun.sleep(Number(delay));
      const response = await session.client.callTool({
        name: 'write_articles',
        arguments: { items: [{ text: marker }] },
      });
      if (response.isError) throw new Error('Tool refused');
      return reply({ stopReason: 'end_turn' });
    }
    if (method === 'session/close') {
      await session.transport.terminateSession();
      await session.client.close();
      sessions.delete(params.sessionId);
      record('close');
      return reply({});
    }
    send({ id, error: { code: -32601, message: 'unsupported' } });
  } catch {
    record('error');
    send({ id, error: { code: -32603, message: 'fixture protocol failed' } });
  }
}
createInterface({ input: process.stdin }).on('line', raw => {
  void handle(raw);
});
