// Offline Codex App Server fixture. Only uses the loopback MCP endpoint from the test.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const trace = (text) => appendFileSync(join(process.env.HOME, 'trace'), text + '\n');
const send = (data) => process.stdout.write(JSON.stringify(data) + '\n');
const ok = (id, result) => send({ id, result });
const notify = (method, params) => send({ method, params });
let client, threadId, tool, turnId, waiting, stopping, temporary, selectedModel;
let model = 'test-lex',
  effort;
const turns = [];
const item = () => ({ threadId, turnId, itemId: 'item' });
function delta(text) {
  notify('item/agentMessage/delta', { ...item(), delta: text });
}
function finish(text, status = 'completed') {
  if (text) delta(text);
  notify('turn/completed', { threadId, turn: { id: turnId, status } });
  if (status === 'completed') turns.unshift({ id: turnId, status });
  turnId = undefined;
}

let serverName = 'lexdistill-session';
let writes = [];
let listed = [];
function generationTool(kind) {
  const name = listed.find((candidate) => candidate.startsWith('generation.' + kind + '.'));
  assert(name);
  return name;
}
let args = {};
function authorize(name, input = {}) {
  tool = name;
  args = input;
  send({
    id: 'authorize',
    method: 'mcpServer/elicitation/request',
    params: {
      threadId,
      turnId,
      mode: 'form',
      message: 'Allow?',
      serverName,
      requestedSchema: { type: 'object', properties: {} },
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: tool, tool_params: {} },
    },
  });
}

async function discover(config) {
  serverName = Object.keys(config?.mcp_servers ?? {})[0] ?? 'lexdistill-session';
  const raw = config?.mcp_servers?.[serverName]?.url;
  if (!raw) return;
  const url = new URL(raw);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  if (serverName.startsWith('lexdistill-textbook-w')) {
    const index = serverName.slice('lexdistill-textbook-w'.length);
    assert.match(url.pathname, /^\/mcp\/textbook\/[\da-f]{32}\/w\/\d+\/[\da-f-]+$/);
    assert(url.pathname.includes('/w/' + index + '/'));
    trace('worker ' + index);
  } else {
    assert.equal(serverName, 'lexdistill-session');
    assert.match(url.pathname, /^\/mcp\/session\/st-[\da-f-]+$/);
  }
  client = new Client(
    { name: 'native-test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(new StreamableHTTPClientTransport(url));
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  assert(names.length);
  listed = names;
  trace('listed ' + names.join(','));
}

async function handle({ method, id, params: p, result }) {
  trace(method ?? 'answer');
  switch (method) {
    case 'initialize':
      if (existsSync(join(process.env.HOME, 'silent'))) {
        trace('silent ' + process.pid);
        return;
      }
      return ok(id, { userAgent: 'lexdistill-fixture' });
    case 'initialized':
      return;
    case 'model/list':
      return ok(id, {
        data: [
          {
            model: 'test-lex',
            displayName: 'Lex',
            inputModalities: existsSync(join(process.env.HOME, 'text-only'))
              ? ['text']
              : ['text', 'image', 'audio'],
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
          },
        ],
      });
    case 'thread/start':
    case 'thread/resume':
    case 'thread/fork': {
      assert.equal(p.sandbox, 'read-only');
      assert.equal(p.approvalPolicy, 'on-request');
      if (p.cwd.includes('lex-exam-engine-')) {
        assert.equal(p.ephemeral, true);
        assert.equal(p.config?.mcp_servers, undefined);
        assert.equal(p.cwd, process.cwd());
        trace('exam ' + p.cwd);
      }
      temporary = p.ephemeral;
      selectedModel = p.model;
      model = p.model ?? model;
      const fork = method === 'thread/fork';
      const name = fork ? 'fork-' + crypto.randomUUID() : (p.threadId ?? crypto.randomUUID());
      if (!fork) {
        threadId = name;
        await discover(p.config);
      }
      return ok(id, {
        thread: { id: name, cwd: p.cwd, ...(fork ? { forkedFromId: threadId } : {}) },
        model,
        sandbox: { type: 'readOnly' },
        approvalPolicy: 'on-request',
      });
    }
    case 'thread/read':
      return ok(id, { thread: { id: threadId, model, reasoningEffort: effort } });
    case 'thread/turns/list':
      return ok(id, { data: turns.slice(0, p.limit), nextCursor: null });
    case 'thread/revert': {
      const pos = turns.findIndex((row) => row.id === p.beforeTurnId);
      assert(pos >= 0);
      turns.splice(0, pos + 1);
      return ok(id, { thread: { id: threadId } });
    }
    case 'thread/compact/start':
      ok(id, {});
      turnId = 'compact';
      notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } });
      notify('item/completed', { threadId, turnId, item: { type: 'contextCompaction', id: 'item' } });
      return finish();
    case 'account/rateLimits/read':
      return ok(id, { rateLimits: { primary: { usedPercent: 19, windowDurationMins: 300 } } });
    case 'turn/start': {
      assert.equal(p.threadId, threadId);
      assert.equal(turnId, undefined);
      assert.equal(p.model ?? null, selectedModel ?? null);
      effort = p.effort;
      const prompt = p.input[0].text;
      const marker = prompt.match(/\[\[([a-z-]+)\]\]/)?.[1] ?? 'chat';
      trace('marker ' + marker);
      if (marker === 'limited') {
        send({ id, error: { code: 429, message: 'private quota diagnostic' } });
        return;
      }
      if (prompt.startsWith('你是 LexDistill')) trace('identity');
      if (prompt.includes('question-only')) assert.equal(marker, 'question');
      turnId = crypto.randomUUID();
      const turn = { id: turnId, status: 'inProgress' };
      ok(id, { turn });
      notify('turn/started', { threadId, turn });
      if (['hold', 'race', 'ignore'].includes(marker)) {
        trace('running ' + process.pid);
        stopping = marker;
        delta('等待');
        return;
      }
      if (marker === 'exit') process.exit(19);
      if (marker === 'failed') {
        notify('turn/completed', {
          threadId,
          turn: { id: turnId, status: 'failed', error: { message: 'private provider diagnostic' } },
        });
        turnId = undefined;
        return;
      }
      if (serverName.startsWith('lexdistill-textbook-w') && ['alpha', 'beta', 'gamma'].includes(marker)) {
        const { requiredContent } =
          await import('../../src/modules/library/__tests__/textbook-pipeline-fixtures.ts');
        writes = Object.entries(requiredContent).map(([kind, body]) => ['write_' + kind, body]);
        return authorize(...writes.shift());
      }
      waiting = marker === 'wait';
      if (waiting || marker === 'tool' || marker === 'question' || marker === 'unknown') {
        tool =
          waiting || marker === 'tool'
            ? 'mistakes.list'
            : marker === 'question'
              ? 'tutor_current_question'
              : 'unknown';
        authorize(tool);
        return;
      }
      if (marker === 'study') {
        const response = await client.callTool({
          name: 'codemode',
          arguments: { code: 'return await tools["learning.plan"]({action:"next"})' },
        });
        assert(!response.isError);
        const summary = JSON.stringify(response.content);
        for (const field of ['topicMemory', 'READING', 'followUps']) assert(summary.includes(field), field);
        assert(!summary.includes('question-only'));
        trace('called learning.plan');
        return finish('已核对学习摘要');
      }
      if (marker === 'pages') {
        assert.equal(prompt, 'instructions\n\n[[pages]]');
        assert.equal(effort, 'low');
        assert.deepEqual(
          p.input.map((part) => part.type),
          ['text', 'image', 'image'],
        );
        assert.deepEqual(
          p.input.slice(1).map((part) => part.url),
          ['data:image/png;base64,AQEB', 'data:image/png;base64,AgIC'],
        );
        assert(!JSON.stringify(p).includes('private-'));
        return finish('pages ok');
      }
      if (['tool-fast', 'tool-drain', 'tool-wait', 'tool-race'].includes(marker)) {
        notify('item/started', {
          threadId,
          turnId,
          item: { id: 'blocked', type: 'webSearch', status: 'inProgress' },
        });
        if (marker === 'tool-fast') return finish('untrusted');
        if (marker === 'tool-drain') {
          // The CLI has a final message pending when the host rejects tool activity.
          await Bun.sleep(40);
          return finish('untrusted');
        }
        if (marker === 'tool-race') stopping = 'race';
        return;
      }
      if (prompt.startsWith('Transcribe existing language exam questions')) {
        assert.equal(p.model, 'test-lex');
        assert.equal(p.effort, 'low');
        assert(process.cwd().includes('lex-exam-engine-'));
        assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)), {
          language: 'en',
          prefix: 'en.',
          pages: [2, 3],
        });
        assert.doesNotMatch(prompt, /Private|student_web|iVBOR|original/);
        assert.deepEqual(
          p.input.map((part) => part.type),
          ['text', 'image', 'image'],
        );
        const digests = p.input.slice(1).map(({ url }) => {
          assert.match(url, /^data:image\/png;base64,iVBOR/);
          return createHash('sha256').update(url.split(',')[1], 'base64').digest('hex');
        });
        trace('pages ' + digests.join(' '));
        const common = { answerSource: 'inferred', answerPage: null, keyQuote: null };
        const base = { skillId: 'en.grammar.verb', level: null, passage: null };
        return finish(
          JSON.stringify({
            complete: true,
            questions: [
              {
                ...common,
                page: 2,
                content: {
                  ...base,
                  type: 'choice',
                  prompt: 'She ___ here.',
                  options: ['is', 'are'],
                  answer: 'A',
                  explanation: '第三人称单数。',
                },
              },
              {
                ...common,
                page: 3,
                content: {
                  ...base,
                  type: 'fill',
                  prompt: 'They ___ here.',
                  answers: ['are'],
                  explanation: '复数形式。',
                },
              },
            ],
          }),
        );
      }
      if (marker === 'written') {
        assert.equal(temporary, true);
        assert.equal(listed.length, 1);
        assert(listed[0].startsWith('learning.submit_grade.') && prompt.includes(listed[0]));
        return authorize(listed[0], {
          score: 88,
          feedback: 'Specific feedback',
          suggestions: ['Add one detail'],
        });
      }
      if (marker === 'generate') {
        assert.equal(temporary, true);
        assert.equal(listed.length, 6);
        assert(listed.every((name) => name.startsWith('generation.') && prompt.includes(name)));
        return authorize(generationTool('config'));
      }
      if (marker === 'outline') {
        assert.equal(temporary, true);
        assert.deepEqual(
          p.input.map((block) => block.type),
          ['text', 'image'],
        );
        assert.equal(p.input[1].url, 'data:image/png;base64,AQID');
        return authorize('library.propose_toc', {
          tocEndPage: 2,
          entries: [{ title: '第一課', level: 'lesson', startPage: 1 }],
        });
      }
      if (marker === 'examples' || marker === 'batch-grade') {
        assert.equal(temporary, true);
        assert.equal(client, undefined);
        if (marker === 'examples') {
          assert(prompt.startsWith('你是外语例句生成器'));
          return finish(
            JSON.stringify({ examples: [{ sentence: 'I drink water.', translation: '我喝水。' }] }),
          );
        }
        assert(prompt.startsWith('你是外语学习批改引擎'));
        assert(prompt.includes('itemId=first') && prompt.includes('itemId=second'));
        const entry = (itemId, score) => ({
          itemId,
          score,
          isCorrect: score >= 80,
          grammarFeedback: '语法',
          nativeNuanceAdvice: '建议',
          refinementSuggestion: '例句',
        });
        return finish(JSON.stringify({ results: [entry('second', 63), entry('first', 81)] }));
      }
      if (marker === 'media') {
        assert.deepEqual(
          p.input.map((block) => block.type),
          ['text', 'image', 'audio'],
        );
        assert.equal(p.input[0].text, '[[media]]');
      }
      if (marker === 'usage') {
        const usage = {
          totalTokens: 21,
          inputTokens: 18,
          outputTokens: 3,
          cachedInputTokens: 1,
          reasoningOutputTokens: 0,
        };
        notify('thread/tokenUsage/updated', {
          threadId,
          turnId,
          tokenUsage: { last: usage, total: usage, modelContextWindow: 8192 },
        });
        notify('item/reasoning/summaryTextDelta', { ...item(), summaryIndex: 0, delta: '摘要' });
      }
      return finish('回复 ' + marker);
    }
    case 'turn/steer':
      assert.equal(p.expectedTurnId, turnId);
      ok(id, { turnId });
      return finish('追加成功');
    case 'turn/interrupt':
      assert.equal(p.turnId, turnId);
      delta('迟到的内容');
      ok(id, {});
      if (stopping === 'ignore') return;
      return finish(null, stopping === 'race' ? 'completed' : 'interrupted');
    case undefined: {
      assert.equal(id, 'authorize');
      if (waiting && result.action !== 'accept') return;
      if (result.action !== 'accept') return finish('已拒绝');
      const response = await client.callTool({ name: tool, arguments: args });
      assert(!response.isError);
      if (tool === 'tutor_current_question')
        assert(JSON.stringify(response.content).includes('question-only'));
      trace('called ' + tool);
      if (tool.startsWith('generation.')) {
        const payload = JSON.parse(response.content[0].text);
        if (tool === generationTool('config')) {
          assert.equal(payload.config.modelId, 'test-lex');
          const { question, listening } = await import('../../src/__tests__/question-generation.fixtures.ts');
          return authorize(generationTool('submit'), {
            requestKey: 'batch',
            questions: [question(), listening()],
          });
        }
        if (tool === generationTool('submit')) {
          writes = [
            [
              generationTool('paper'),
              { requestKey: 'paper', title: 'Test', questionIds: payload.questionIds },
            ],
          ];
          return authorize(generationTool('audio'), { materialId: payload.materialIds[1] });
        }
      }
      if (writes.length) return authorize(...writes.shift());
      return finish('已核对');
    }
    default:
      throw new Error('Unexpected operation');
  }
}

try {
  if (process.env.CODEX_HOME === process.env.HOME) {
    assert.equal(process.env.ACP_CUSTOM_PROVIDER_API_KEY, undefined);
    trace('default-home');
  } else {
    assert(readFileSync(join(process.env.CODEX_HOME, 'config.toml'), 'utf8').includes('test-lex'));
    const key = process.env.ACP_CUSTOM_PROVIDER_API_KEY;
    assert(['fixture-only-one', 'fixture-only-two'].includes(key));
    trace(key === 'fixture-only-one' ? 'custom-one' : 'custom-two');
  }
  assert.deepEqual(process.argv.slice(2), ['app-server', '--listen', 'stdio://']);
  for await (const line of createInterface({ input: process.stdin })) await handle(JSON.parse(line));
  await client?.close();
  trace('eof');
} catch (error) {
  trace(
    'failed ' +
      error.name +
      ' ' +
      error.stack?.split('\n').find((line) => line.includes('native-agent.mjs:')),
  );
  process.exit(2);
}
