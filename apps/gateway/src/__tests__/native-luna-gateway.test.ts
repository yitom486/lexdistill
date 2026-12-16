import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WsEventTypes, type WsEnvelope } from '@lexdistill/protocol';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';

const mode = process.env['LEXDISTILL_LUNA_PROBE'];
const userId = 'synthetic';
const agentOptions = { runtimeId: 'codex-native', model: 'gpt-6-luna', effort: 'low', ephemeral: true };

async function withGateway(run: (gateway: GatewayServer, repo: DrizzleLearnerRepository, sessionId: string) => Promise<void>) {
  const cwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), 'lexdistill-turn-'));
  const repo = new DrizzleLearnerRepository(':memory:');
  const gateway = new GatewayServer(repo, undefined, memoryAcpLedgerBackend(), undefined, { totalMs: 120_000 });
  const http = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 150,
    fetch(req) {
      const token = /^\/mcp\/session\/([^/]+)$/.exec(new URL(req.url).pathname)?.[1];
      return token ? gateway.sessionToolBridge.handleRequest(token, req) : new Response(null, { status: 404 });
    },
  });
  gateway.mcpBaseUrl = http.url.origin;
  try {
    process.chdir(dir);
    const session = gateway.sessionManager.createSession(userId, 'ja', 'N5');
    if (!session.ok) throw session.error;
    await run(gateway, repo, session.value.id);
  } finally {
    process.chdir(cwd);
    try {
      await gateway.activeTurns.shutdown();
      await gateway.acpAdapterPool.closeAll();
    } finally {
      await http.stop(true);
      await gateway.telemetry.shutdown();
      repo.getRawDb().close();
      await rm(dir, { recursive: true, force: true });
    }
  }
}

function envelope(sessionId: string, type: WsEnvelope['type'], payload: unknown): WsEnvelope {
  return { id: crypto.randomUUID(), sessionId, type, payload, version: '1.0', timestamp: Date.now() };
}

it.skipIf(mode !== 'cancel')('interrupts a real native turn after its first text and releases the lane', () =>
  withGateway(async (gateway, _repo, sessionId) => {
    const request = envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
      userId, agentOptions: { ...agentOptions, lane: 'coach' },
      input: '请按编号逐行写出 60 个日语 N5 例句及简短中文翻译。不要使用任何工具。',
    });
    let stop: ReturnType<GatewayServer['handleClientMessage']> | undefined;
    let started = 0, deltas = 0, terminal = 0;
    const response = await gateway.handleClientMessage(request, event => {
      if (event.type === WsEventTypes.AGENT_TURN_COMPLETED) terminal++;
      if (event.type === WsEventTypes.AGENT_TEXT_DELTA && ++deltas === 1) {
        started = Date.now();
        stop = gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TURN_INTERRUPT,
          { lane: 'coach', turnId: request.id }));
      }
    });
    const ack = await stop;
    const state = response.ok ? (response.value.payload as { status?: string }).status : response.error.code;
    console.info('live interrupt', { state, ack: ack?.ok ? ack.value.type : ack?.error.code,
      deltas, terminal, ms: started && Date.now() - started });
    expect(ack).toMatchObject({ ok: true, value: { payload: { status: 'INTERRUPT_ACK' } } });
    expect(state).toBe('INTERRUPTED');
    expect(terminal).toBe(1);
    expect(deltas).toBe(1);
    expect(gateway.sessionManager.getAgentSession(sessionId, 'coach')).toBeFalsy();
    for (const entry of gateway.acpLedger.listConversations()) {
      expect(gateway.acpLedger.getTranscriptItems(entry.id)).toHaveLength(0);
    }
  }), 160_000);

it.skipIf(mode !== 'vocabulary' && mode !== 'row')('saves one explanation via native Luna and the gateway fixed task', () =>
  withGateway(async (gateway, repo, sessionId) => {
    const scope = { userId, documentId: 'synthetic', chapterId: 'lesson' };
    const seed = await repo.seedTextbookTocSkeleton({ userId, documentId: scope.documentId, title: '测试', language: 'ja',
      entries: [{ id: scope.chapterId, title: '第一课', level: 'lesson', startPage: 1 }] });
    if (!seed.ok) throw seed.error;
    const words = await repo.writeTextbookContent(scope, 'vocabulary', { items: [
      { word: '学校', reading: 'がっこう', meaning: '学校', level: 'N5' },
      { word: '猫', reading: 'ねこ', meaning: '猫', level: 'N5' },
    ] });
    if (!words.ok) throw words.error;
    const list = await repo.listVocabulary(userId, 'ja');
    if (!list.ok) throw list.error;
    const word = list.value.find(item => item.word === '学校')!;
    const db = repo.getRawDb();
    const cards = () => db.query('SELECT * FROM flashcards ORDER BY id').all();
    const before = cards();
    const row = mode === 'row';
    const vocabularyTarget = row ? { textbookVocabularyId: word.sources[0]!.textbookVocabularyId! }
      : { vocabularyId: word.id, language: word.language };
    const request = envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
      userId, intent: 'EXPLAIN',
      agentOptions: { ...agentOptions, lane: 'learning', task: 'vocabulary.explain', vocabularyTarget },
      input: '请为「学校」（がっこう）生成简短的中文讲解并保存。',
    });
    const response = await gateway.handleClientMessage(request, () => {});
    const summary = response.ok ? response.value.payload as { status?: string; failure?: { code?: string } } : undefined;
    const versions = db.query('SELECT learning_version AS version FROM global_vocabulary ORDER BY word').all();
    const updated = await repo.getVocabularyById(userId, 'ja', word.id);
    const stored = db.query('SELECT learning_json AS content FROM textbook_vocabulary WHERE id=?')
      .get(word.sources[0]!.textbookVocabularyId!) as { content?: string };
    const learning = row ? stored.content && JSON.parse(stored.content) : updated.ok && updated.value?.learning;
    console.info('live vocabulary', { status: summary?.status, failure: response.ok ? summary?.failure?.code : response.error.code,
      versions, hasExplanation: !!(learning && learning.explanation) });
    expect(summary?.status).toBe('COMPLETED');
    expect(learning && learning.source).toBe('AI');
    expect(!!(learning && learning.explanation)).toBe(true);
    expect(db.query('SELECT learning_version AS version FROM global_vocabulary WHERE id=?').get(word.id)).toEqual({ version: row ? 0 : 1 });
    expect(db.query('SELECT SUM(learning_version) AS n FROM global_vocabulary').get()).toEqual({ n: row ? 0 : 1 });
    expect(db.query('SELECT SUM(learning_version) AS n FROM textbook_vocabulary').get()).toEqual({ n: row ? 1 : 0 });
    expect(cards()).toEqual(before);
  }), 160_000);

for (const [source, input, evidence] of [
  ['news', '模拟新闻《新区間の開通》原句「来春開通する予定です。」我说已经开通，哪里错了？请引用「予定」解释，再扮演同事用日语追问我一句。', '予定'],
  ['book', '原创教材第一课「これは本です。」物品在说话人手里。我选了「それ」，请引用「これ」解释选错原因，最后换成一把伞让我再练习。', 'これ'],
] as const) {
  it.skipIf(mode !== 'lesson')('answers a synthetic ' + source + ' follow-up with Japanese evidence', () =>
    withGateway(async (gateway, _repo, sessionId) => {
      const response = await gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
        userId, agentOptions: { ...agentOptions, lane: 'coach' }, input: input + '不要调用工具。限 120 字。',
      }));
      if (!response.ok) throw response.error;
      const turn = response.value.payload as { status: string; source: string; model: string; finalOutput: string };
      console.info('lesson', source, { status: turn.status, source: turn.source, model: turn.model,
        cited: turn.finalOutput.includes(evidence), length: turn.finalOutput.length });
      expect(turn.status).toBe('COMPLETED');
      expect(turn.source).toBe('agent');
      expect(turn.model).toBe(agentOptions.model);
      expect(turn.finalOutput.includes(evidence)).toBe(true);
      expect(turn.finalOutput).toMatch(source === 'book' ? /傘|かさ|伞/ : /[？?]/);
    }), 150_000);
}

function syntheticCode() {
  const code = String(10000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 90000);
  const synth = Bun.spawnSync(['python3', join(import.meta.dir, 'spoken-code.py'), code]);
  if (synth.exitCode || synth.stdout.length < 1000) throw new Error('Synthetic fixture requires Python 3 and Flite SLT');
  return { code, audio: { mimeType: 'audio/wav', data: synth.stdout.toString('base64') } };
}

it.skipIf(mode !== 'voice' && mode !== 'voice-stop')('validates one native recording with a synthetic spoken code', () =>
  withGateway(async (gateway, _repo, sessionId) => {
    const model = 'gpt-6.3-astra';
    const options = await gateway.getRuntimeOptions(agentOptions.runtimeId, model);
    expect(options.audioPromptSupport).toBe('supported');
    const { code, audio } = syntheticCode();
    const stop = mode === 'voice-stop';
    const request = envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
      userId, intent: 'FREE_COACH', agentOptions: { ...agentOptions, model, lane: 'coach' },
      audio,
      input: '听录音中用英语念的数字，不要调用工具或猜测。' + (stop
        ? '先写出这串数字，然后逐行写出六十句练习这些数字的例句。'
        : '仅输出听到的五位阿拉伯数字，不加空格、标点或解释。'),
    });
    const start = Date.now();
    let firstMs: number | undefined;
    let interrupt: ReturnType<GatewayServer['handleClientMessage']> | undefined;
    let deltas = 0;
    const result = await gateway.handleClientMessage(request, event => {
      if (event.type !== WsEventTypes.AGENT_TEXT_DELTA || (event.payload as { source: string }).source !== 'agent') return;
      if (++deltas !== 1) return;
      firstMs = Date.now() - start;
      if (stop) interrupt = gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TURN_INTERRUPT,
        { lane: 'coach', turnId: request.id }));
    });
    const ack = await interrupt;
    if (!result.ok) throw new Error(result.error.code);
    const turn = result.value.payload as { finalOutput: string; source: string; status: string; failure?: { code: string } };
    const matched = turn.finalOutput.trim() === code;
    console.info('native voice', { model, firstMs, deltas, ms: Date.now() - start, status: turn.status,
      source: turn.source, failure: turn.failure?.code, matched: stop ? undefined : matched });
    expect(turn.status).toBe(stop ? 'INTERRUPTED' : 'COMPLETED');
    if (stop) {
      expect(ack?.ok).toBe(true);
      expect(deltas).toBe(1);
      expect(gateway.sessionManager.getAgentSession(sessionId, 'coach')).toBeFalsy();
    } else {
      expect(turn.source).toBe('agent');
      expect(matched).toBe(true);
    }
  }), 60000);

it.skipIf(mode !== 'voice-dialog')('answers a second recording in the same native thread with no audio in the transcript', () =>
  withGateway(async (gateway, _repo, sessionId) => {
    const model = 'gpt-6.3-astra';
    const options = await gateway.getRuntimeOptions(agentOptions.runtimeId, model);
    expect(options.audioPromptSupport).toBe('supported');
    const first = syntheticCode();
    const next = syntheticCode();
    if (first.code === next.code) throw new Error('Synthetic recordings must differ');
    let threadId: string | undefined;
    for (const [index, sample] of [first, next].entries()) {
      const start = Date.now();
      const result = await gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
        userId, intent: 'FREE_COACH', audio: sample.audio,
        agentOptions: { ...agentOptions, model, lane: 'coach', ...(threadId ? { threadId } : {}) },
        input: index === 0 ? '听英文录音，只写出听到的五位阿拉伯数字，禁止使用工具。'
          : '听新的英文录音。依次写出上一轮的五位数字和本轮的五位数字，两串用一个斜杠分隔，不要其他文字或工具。',
      }));
      if (!result.ok) throw new Error(result.error.code);
      const turn = result.value.payload as { status: string; source: string; model: string; threadId?: string; finalOutput: string };
      expect(turn.status).toBe('COMPLETED');
      expect(turn.source).toBe('agent');
      expect(turn.model).toBe(model);
      if (!turn.threadId) throw new Error('Missing thread');
      if (threadId) expect(turn.threadId === threadId).toBe(true);
      threadId = turn.threadId;
      const matched = turn.finalOutput.trim() === (index === 0 ? first.code : first.code + '/' + next.code);
      const items = gateway.acpLedger.getTranscriptItems(threadId);
      console.info('voice-dialog', { turn: index + 1, ms: Date.now() - start, matched, entries: items?.length });
      expect(matched).toBe(true);
      expect(items).toHaveLength((index + 1) * 2);
      const history = JSON.stringify([items, gateway.acpLedger.listConversations()]);
      for (const value of [first, next]) expect(history.includes(value.audio.data.slice(0, 128))).toBe(false);
    }
  }), 60000);
