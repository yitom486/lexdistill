import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AcpAgentSession } from '@lexdistill/agent-runtime';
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

type LiveReply = { threadId: string; status: string; source: string; finalOutput: string; failure?: { code: string } };
function liveSend(gateway: GatewayServer, sessionId: string) {
  return async (input: string, threadId?: string, focus?: Record<string, unknown>) => {
    const response = await gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
      userId, input, intent: focus ? 'EXPLAIN' : 'FREE_COACH',
      agentOptions: { ...agentOptions, ephemeral: false, lane: focus ? 'learning' : 'coach',
        approvalPolicy: 'never', ...(threadId ? { threadId } : {}) },
      ...(focus ? { contextSnapshot: { targetLanguage: 'ja', focus } } : {}),
    }));
    if (!response.ok) throw response.error;
    const reply = response.value.payload as LiveReply;
    if (reply.status !== 'COMPLETED') throw new Error('Live turn failed: ' + reply.failure?.code);
    expect(reply.source).toBe(input.startsWith('/agent') ? 'local' : 'agent');
    expect(reply.threadId).toBeTruthy();
    return reply;
  };
}

it.skipIf(mode !== 'tutor')('reads a hidden passage suffix over MCP and switches questions without leaking into coach', () =>
  withGateway(async (gateway, _repo, id) => {
    const send = liveSend(gateway, id);
    const suffix = crypto.randomUUID().slice(0, 8);
    const second = crypto.randomUUID().slice(0, 8);
    const base = { kind: 'QUESTION', questionType: 'READING', skillTag: 'reading' };
    const first = await send('先调用 tutor_current_question 核对题干，再调用 tutor_read_material 从 offset 6000 获取末段，只回答末段的编号。', undefined, {
      ...base, surface: '最後の受付番号は何ですか。', passage: '受付は駅の前です。'.repeat(680) + '最後の受付番号は ' + suffix + ' です。',
    });
    const session = gateway.sessionManager.getAgentSession(id, 'learning');
    if (!(session instanceof AcpAgentSession)) throw new Error('Missing tutor session');
    const calls = () => session.listMcpTokens().flatMap(token => gateway.sessionToolBridge.takeRecords(token))
      .filter(call => call.ok).map(call => call.toolName);
    const tools = calls();
    console.info('live tutor', { tools, readSuffix: first.finalOutput.includes(suffix) });
    expect(tools).toContain('tutor_current_question');
    expect(tools).toContain('tutor_read_material');
    expect(first.finalOutput).toContain(suffix);
    const next = await send('这题请重新调用 tutor_current_question 核对题干。只回答本题的座位编号。', first.threadId, {
      ...base, surface: '指定席の番号は ' + second + ' です。番号は何ですか。',
    });
    expect(next.threadId).toBe(first.threadId);
    expect(calls()).toContain('tutor_current_question');
    expect(next.finalOutput).toContain(second);
    expect(next.finalOutput).not.toContain(suffix);
    expect(await gateway.listAgentSessions({})).toMatchObject({ok:true,value:{sessions:[]}});
    const main = await send('日语练习。仅根据这段对话，上一题的座位编号是什么？没有则只回答 NONE。不要调用工具。');
    expect(main.threadId).not.toBe(first.threadId);
    expect(main.finalOutput).toContain('NONE');
    expect(main.finalOutput).not.toContain(second);
  }), 420_000);

it.skipIf(mode !== 'controls')('forks, restores and rewinds only the live coach branch', () =>
  withGateway(async (gateway, _repo, id) => {
    const send = liveSend(gateway, id);
    const code = crypto.randomUUID().slice(0, 8);
    const childCode = crypto.randomUUID().slice(0, 8);
    const parent = await send('日语课本编号是 ' + code + '。记住编号，只回复 OK，不调用工具。');
    const help = await send('/agent', parent.threadId);
    expect(help.finalOutput).toContain('/agent fork');
    expect(help.finalOutput).toContain('/agent rewind');
    const fork = await send('/agent fork', parent.threadId);
    expect(fork.threadId).not.toBe(parent.threadId);
    const child = await send('本课练习编号是 ' + childCode + '。请只复述上一轮课本编号，不调用工具。', fork.threadId);
    expect(child.threadId).toBe(fork.threadId);
    expect(child.finalOutput).toContain(code);
    const rewind = await send('/agent rewind 1 confirm', child.threadId);
    expect(rewind.threadId).toBe(fork.threadId);
    expect(gateway.acpLedger.getTranscriptItems(parent.threadId)).toHaveLength(2);
    expect(gateway.acpLedger.getTranscriptItems(fork.threadId)).toHaveLength(2);
    const after = await send('请仅根据对话，回答课本编号和练习编号，未提过的编号写 NONE。不调用工具。', fork.threadId);
    expect(after.threadId).toBe(fork.threadId);
    expect(after.finalOutput).toContain(code);
    expect(after.finalOutput).toContain('NONE');
    expect(after.finalOutput).not.toContain(childCode);
  }), 420_000);

it.skipIf(mode !== 'steer')('receives a new code while a real native reply is streaming', () =>
  withGateway(async (gateway, _repo, id) => {
    const code = crypto.randomUUID().slice(0, 8);
    const request = envelope(id, WsEventTypes.CLIENT_TURN_SEND, {
      userId, intent: 'FREE_COACH', agentOptions: { ...agentOptions, lane: 'coach' },
      input: '分行列出四十个日语动词及其中文翻译，不要调用工具。如果收到追加要求立即执行。',
    });
    let steer: ReturnType<GatewayServer['handleClientMessage']> | undefined;
    const response = await gateway.handleClientMessage(request, event => {
      if (event.type === WsEventTypes.AGENT_TEXT_DELTA && !steer) {
        steer = gateway.handleClientMessage(envelope(id, WsEventTypes.CLIENT_TURN_STEER, {
          lane: 'coach', turnId: request.id, input: '现在停止列举，直接回复本课编号 ' + code + ' 后结束。',
        }));
      }
    });
    expect(await steer).toMatchObject({ok:true,value:{payload:{status:'STEER_ACK'}}});
    if (!response.ok) throw response.error;
    expect(response.value.payload).toMatchObject({status:'COMPLETED',finalOutput:expect.stringContaining(code)});
  }), 160_000);

it.skipIf(mode !== 'coach-tools')('discovers due cards, reads a random card and requests navigation through native ACP', () =>
  withGateway(async (gateway, repo, sessionId) => {
    await repo.updateLearnerProfile(userId, { targetLanguage: 'ja' });
    const seeds = await repo.getDueCards('student_web_01', 1, { language: 'ja', dueOnly: true });
    if (!seeds.ok || !seeds.value[0]) throw new Error('missing fixture');
    const id = 'probe-' + crypto.randomUUID();
    const saved = await repo.saveCard({ ...seeds.value[0], id, userId });
    if (!saved.ok) throw saved.error;
    const due = await repo.getDueCards(userId, 50, { dueOnly: true });
    expect(due.ok && due.value.some(c => c.id === id)).toBe(true);
    const targets: string[] = [];
    const response = await gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
      userId, intent: 'FREE_COACH', agentOptions: { ...agentOptions, lane: 'coach', approvalPolicy: 'never' },
      input: '请查看我所有到期的复习卡，告诉我编号以 probe- 开头的那张卡的完整编号。接着切换到卡片页面。不要给卡片评分。',
    }), event => {
      if (event.type !== WsEventTypes.AGENT_TOOL_CALL) return;
      const command = event.payload as { clientCommand?: boolean; callId: string; toolName: string; args: { target: string } };
      if (!command.clientCommand) return;
      targets.push(command.args.target);
      void gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TOOL_RESULT, {
        toolName: command.toolName, callId: command.callId, ok: command.args.target === 'CARDS',
      }));
    });
    if (!response.ok) throw response.error;
    const turn = response.value.payload as { status: string; finalOutput: string; failure?: { code: string } };
    const session = gateway.sessionManager.getAgentSession(sessionId, 'coach');
    if (!(session instanceof AcpAgentSession)) throw new Error('Missing live coach');
    const calls = session.listMcpTokens().flatMap(token => gateway.sessionToolBridge.takeRecords(token))
      .filter(call => call.ok).map(call => call.toolName);
    console.info('live coach', { calls, status: turn.status, failure: turn.failure?.code, read: turn.finalOutput?.includes(id), targets });
    expect(turn.status).toBe('COMPLETED');
    expect(turn.finalOutput).toContain(id);
    expect(targets).toEqual(['CARDS']);
    expect(calls).toContain('flashcards.due');
    expect(calls).toContain('ui.navigate');
    expect(calls).not.toContain('flashcards.review');
  }), 160_000);

const studyLoop = mode === 'study-loop' || mode === 'study-choice';
it.skipIf(mode !== 'study' && !studyLoop)('chooses an observed skill, retrieves a private example and waits for an answer', () =>
  withGateway(async (gateway, repo, sessionId) => {
    const track = await repo.updateLearnerProfile(userId, { targetLanguage: 'en', learnerLevel: 'INTERMEDIATE' });
    if (!track.ok) throw track.error;
    const skill = { id: 'en.grammar.time', name: 'until', dimension: 'GRAMMAR' as const, totalAttempts: 4,
      correctAttempts: 1, consecutiveErrors: 2, status: 'WEAKNESS' as const, proficiency: 0.25 };
    const metric = await repo.saveSkillMetric(userId, skill);
    if (!metric.ok) throw metric.error;
    const marker = 'Z' + crypto.randomUUID().slice(0, 8);
    const now = new Date().toISOString();
    const saved = await repo.saveDocument({ id: 'book-' + crypto.randomUUID(), userId, language: 'en',
      title: 'Travel notes', sourceKind: 'user_import', createdAt: now, updatedAt: now,
      content: 'We waited at gate ' + marker + ' until noon.' });
    if (!saved.ok) throw saved.error;
    const request = envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
      userId, intent: 'FREE_COACH', agentOptions: { ...agentOptions, lane: 'coach', approvalPolicy: 'never' },
      input: '根据我的练习记录，选一个需要巩固的英语词，用 learning.library 的 search 从我的资料中找一句原话，把这个词挖空。只发一道题和资料标题，等我回答，先别透露答案。',
    });
    let streamed = '';
    const collect = (event: WsEnvelope) => {
      if (event.type === WsEventTypes.AGENT_TEXT_DELTA) streamed += (event.payload as { delta: string }).delta;
    };
    const reply = await gateway.handleClientMessage(request, collect);
    if (!reply.ok) throw reply.error;
    const turn = reply.value.payload as { status: string; finalOutput: string };
    const session = gateway.sessionManager.getAgentSession(sessionId, 'coach');
    if (!(session instanceof AcpAgentSession)) throw new Error('Missing study session');
    const trace = session.listMcpTokens().flatMap(token => gateway.sessionToolBridge.takeRecords(token));
    const calls = trace.filter(call => call.ok).map(call => [call.toolName, (call.args as { action?: string }).action].join('/'));
    console.info('live study', { status: turn.status, calls, found: turn.finalOutput?.includes(marker),
      failures: trace.filter(call => !call.ok).map(call => [call.toolName, call.result?.slice(0, 120)]) });
    expect(turn.status).toBe('COMPLETED');
    expect(calls).toContain('learning.plan/next');
    expect(calls).toContain('learning.library/search');
    expect(calls).toContain('learning.library/cloze');
    expect(turn.finalOutput).toContain(marker);
    expect(turn.finalOutput).toContain('Travel notes');
    expect(turn.finalOutput).not.toMatch(/until/i);
    expect(streamed).toBe(turn.finalOutput);
    if (studyLoop) {
      const db = repo.getRawDb();
      const history = () => db.query('SELECT changed_material, matches_original FROM coach_cloze ORDER BY id').all();
      const follow = async (input: string) => {
        streamed = '';
        const response = await gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
          userId, intent: 'FREE_COACH', input,
          agentOptions: { ...agentOptions, lane: 'coach', approvalPolicy: 'never', threadId: session.threadId },
        }), collect);
        if (!response.ok) throw response.error;
        const result = response.value.payload as { status: string; finalOutput: string };
        const records = session.listMcpTokens().flatMap(token => gateway.sessionToolBridge.takeRecords(token));
        console.info('live feedback', { status: result.status,
          calls: records.map(call => [call.toolName, call.ok]), history: history() });
        expect(result.status).toBe('COMPLETED');
        expect(records.some(call => call.toolName === 'learning.progress')).toBe(false);
        expect(streamed).toBe(result.finalOutput);
        return result.finalOutput;
      };
      expect(history()).toEqual([{ changed_material: 0, matches_original: null }]);
      expect(await follow('before')).toMatch(/until/i);
      expect(history()).toEqual([{ changed_material: 0, matches_original: 0 }]);
      // Advance only the fixture timestamps. The application uses its normal clock.
      db.run('UPDATE coach_cloze SET issued_at=issued_at-90000000, answered_at=answered_at-90000000');
      const newMarker = 'K' + crypto.randomUUID().slice(0, 8);
      const other = await repo.saveDocument({ id: crypto.randomUUID(), userId, language: 'en', sourceKind: 'user_import',
        title: 'Museum rules', createdAt: now, updatedAt: now, content: 'The gallery ' + newMarker + ' stays open until nine.' });
      if (!other.ok) throw other.error;
      const question = await follow(mode === 'study-choice'
        ? '今天该巩固什么？请根据我上次的作答安排一道题，题型你来定。用我的资料换一句新原文，别提前揭晓答案。'
        : '我今天该复习什么？请用我的资料换一句没练过的原文填空，等我答，先不要给答案。');
      expect(question).toContain(newMarker);
      if (mode === 'study-choice') {
        const option = /^([A-D])\. until$/imu.exec(question)?.[1];
        if (!option) throw new Error('No matching choice on the delivered exercise');
        expect(question.match(/until/gi)).toHaveLength(1);
        expect(question).toContain('Museum rules');
        expect(question).toContain('____');
        await follow(option);
      } else {
        expect(question).not.toMatch(/until/i);
        await follow('until');
      }
      expect(history()).toEqual([{ changed_material: 0, matches_original: 0 }, { changed_material: 1, matches_original: 1 }]);
      expect(repo.practiceHistory(userId, 'en').observations).toBe(0);
    }
    const profile = await repo.getProfileSnapshot(userId, 'en');
    if (!profile.ok) throw profile.error;
    expect(profile.value.allMetrics.find(m => m.id === skill.id)).toMatchObject(skill);
  }), studyLoop ? 360_000 : 160_000);

it.skipIf(mode !== 'study-news')('selects a phrase from a public summary and delivers a verified choice', () =>
  withGateway(async (gateway, repo, sessionId) => {
    const track = await repo.updateLearnerProfile(userId, { targetLanguage: 'en', learnerLevel: 'INTERMEDIATE' });
    if (!track.ok) throw track.error;
    const response = await gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
      userId, intent: 'FREE_COACH', agentOptions: { ...agentOptions, lane: 'coach', approvalPolicy: 'never' },
      input: '请从应用的英语国际新闻栏目找一条公开摘要，提炼并核实一个有用的英语短语及其原句。把这个短语挖空，给我一道有三个选项的选择题和出处。等我回答再解释。',
    }));
    if (!response.ok) throw response.error;
    const session = gateway.sessionManager.getAgentSession(sessionId, 'coach');
    if (!(session instanceof AcpAgentSession)) throw new Error('Missing news session');
    const trace = session.listMcpTokens().flatMap(token => gateway.sessionToolBridge.takeRecords(token));
    const calls = trace.filter(call => call.ok).map(call => [call.toolName, (call.args as { action?: string }).action].join('/'));
    const { status, finalOutput } = response.value.payload as { status: string; finalOutput: string };
    const feed = trace.find(call => call.toolName === 'learning.news' && call.ok)?.result;
    console.info('live news', { status, calls, failed: trace.filter(c => !c.ok).map(c => {
      const args = c.args as { action?: string; newsRef?: string; quote?: string; query?: string };
      return { action: args.action, reason: c.result?.slice(0, 100), knownRef: !!args.newsRef && feed?.includes(args.newsRef),
        quoted: !!args.quote && feed?.includes(JSON.stringify(args.quote).slice(1, -1)) };
    }) });
    expect(status).toBe('COMPLETED');
    expect(calls).toContain('learning.news/');
    expect(calls).toContain('learning.library/discover');
    expect(calls).toContain('learning.library/choice');
    const db = repo.getRawDb();
    const row = db.query<{ quote: string; answer: string; source_ref: string; choices_json: string }, []>(
      'SELECT quote, answer, source_ref, choices_json FROM coach_cloze WHERE news_title IS NOT NULL AND answered_at IS NULL'
    ).get();
    if (!row) throw new Error('No verified news question');
    expect(trace.some(call => {
      const args = call.args as { action?: string; newsRef?: string; query?: string; quote?: string };
      return call.ok && args.action === 'discover' && args.newsRef === row.source_ref &&
        args.query === row.answer && !!call.result?.includes('"quote":' + JSON.stringify(row.quote));
    })).toBe(true);
    expect(finalOutput).toContain(row.quote.replace(row.answer, '____'));
    const options: string[] = JSON.parse(row.choices_json);
    expect(options).toHaveLength(3);
    for (const [index, option] of options.entries()) expect(finalOutput).toContain('ABC'[index] + '. ' + option);
    expect(repo.practiceHistory(userId, 'en').observations).toBe(0);
  }), 160_000);

it.skipIf(mode !== 'study-week')('plans a week from the active thread without issuing a question or recording a grade', () =>
  withGateway(async (gateway, repo, sessionId) => {
    const track = await repo.updateLearnerProfile(userId, { targetLanguage: 'en', learnerLevel: 'INTERMEDIATE' });
    if (!track.ok) throw track.error;
    const coach = { ...agentOptions, lane: 'coach', approvalPolicy: 'never' };
    const send = (input: string, threadId?: string) =>
      gateway.handleClientMessage(envelope(sessionId, WsEventTypes.CLIENT_TURN_SEND, {
        userId, intent: 'FREE_COACH', input, agentOptions: { ...coach, ...(threadId ? { threadId } : {}) },
      }));
    const start = await send('我想规划英语复习，等我下一条再开始。只回复“好的”。');
    if (!start.ok) throw start.error;
    const session = gateway.sessionManager.getAgentSession(sessionId, 'coach');
    if (!(session instanceof AcpAgentSession) || !session.threadId) throw new Error('Missing study thread');
    for (const token of session.listMcpTokens()) gateway.sessionToolBridge.takeRecords(token);
    const db = repo.getRawDb();
    const now = Date.now();
    const add = (answer: string, daysAgo: number, matched: boolean, changed: boolean, thread = session.threadId) => {
      if (!thread) throw new Error('Missing fixture thread');
      const at = now - daysAgo * 86_400_000;
      db.run(`INSERT INTO coach_cloze(user_id,language,thread_id,news_title,source_ref,quote,answer,target_key,
        material_key,issued_at,answered_at,matches_original,changed_material) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [userId, 'en', thread, 'Sample', crypto.randomUUID(), 'A sentence with ' + answer + '.', answer, answer,
          crypto.randomUUID(), at - 1000, at, Number(matched), Number(changed)]);
    };
    // Rotate the priorities. The prompt contains no target names.
    const swap = crypto.randomUUID().charCodeAt(0) % 2 === 0;
    const priority = swap ? 'although' : 'unless';
    const other = swap ? 'unless' : 'although';
    add(other, 3, true, false);
    add(priority, 4, false, false);
    add(priority, 2, false, true);
    add('meanwhile', 0.25, true, false);
    add('otherwise', 20, false, false, 'other-thread');
    const history = () => db.query('SELECT * FROM coach_cloze ORDER BY id').all();
    const before = history();
    const result = await send('根据这个会话里的实际练习，帮我安排未来一周英语复习。先列今天到期的词，最优先的写在第一位并说明原因和题型，再列未来几天到期的词及日期。只排计划，先别出题、联网或记录成绩。', session.threadId);
    if (!result.ok) throw result.error;
    const { status, finalOutput } = result.value.payload as { status: string; finalOutput: string };
    const text = finalOutput.toLowerCase();
    const records = session.listMcpTokens().flatMap(token => gateway.sessionToolBridge.takeRecords(token));
    console.info('live weekly plan', { status, calls: records.map(call => [call.toolName, call.ok]),
      priorityFirst: text.indexOf(priority) >= 0 && text.indexOf(priority) < text.indexOf(other) });
    expect(status).toBe('COMPLETED');
    expect(records.some(call => call.ok && call.toolName === 'learning.plan' && (call.args as { action: string }).action === 'next')).toBe(true);
    expect(records.some(call => ['learning.news', 'learning.progress', 'learning.check_cloze'].includes(call.toolName))).toBe(false);
    expect(text).toContain(priority);
    expect(text.indexOf(priority)).toBeLessThan(text.indexOf(other));
    expect(text.indexOf(other)).toBeLessThan(text.indexOf('meanwhile'));
    expect(text).toMatch(/选择|选一|选项|choice/u);
    expect(text).not.toContain('otherwise');
    expect(history()).toEqual(before);
    expect(repo.practiceHistory(userId, 'en').observations).toBe(0);
  }), 260_000);

it.skipIf(mode !== 'study-topics')('plans from retained tutor activity without reading a hidden transcript or inventing grades', () =>
  withGateway(async (gateway, repo, id) => {
    const track = await repo.updateLearnerProfile(userId, { targetLanguage: 'ja', learnerLevel: 'BEGINNER' });
    if (!track.ok) throw track.error;
    expect(track.value.targetLanguage).toBe('ja');
    const send = liveSend(gateway, id);
    const marker = crypto.randomUUID().slice(0, 12);
    const tutor = await send('只回答题干里的受付番号。', undefined, {
      kind: 'QUESTION', questionType: 'READING', skillTag: 'reading', surface: '受付番号は ' + marker + ' です。番号は何ですか。',
    });
    expect(tutor.finalOutput).toContain(marker);
    const main = await send('请查一下我当前语种各专题的实际学习记录。哪个专题有导师追问，追问了几次？能判断独立掌握程度吗？只建议下一步，不出题、不联网、不写成绩。');
    expect(main.threadId).not.toBe(tutor.threadId);
    const session = gateway.sessionManager.getAgentSession(id, 'coach');
    if (!(session instanceof AcpAgentSession)) throw new Error('Missing coach session');
    const records = session.listMcpTokens().flatMap(token => gateway.sessionToolBridge.takeRecords(token));
    const plan = records.find(call => call.ok && call.toolName === 'learning.plan' && (call.args as {action:string}).action === 'next');
    expect(plan?.result).toContain('topicMemory');
    expect(JSON.stringify(records)).not.toContain(marker);
    expect(main.finalOutput).not.toContain(marker);
    expect(main.finalOutput).toMatch(/阅读|読解|READING/iu);
    expect(main.finalOutput).toMatch(/[一1１]/u);
    expect(main.finalOutput).toMatch(/不足|不够|无法|缺少|没有|不能|还[没不]|暂无|难以|不代表/u);
    expect((await gateway.listAgentSessionItems({ sessionId: tutor.threadId })).ok).toBe(false);
    expect(repo.practiceHistory(userId, 'ja').observations).toBe(0);
  }), 260_000);

it.skipIf(mode !== 'study-adapt')('checks a real prepared review and adapts after a delayed recovery', () =>
  withGateway(async (gateway, repo, id) => {
    const track = await repo.updateLearnerProfile(userId, { targetLanguage: 'en', learnerLevel: 'INTERMEDIATE' });
    if (!track.ok) throw track.error;
    const send = async (input: string, threadId?: string) => {
      const result = await gateway.handleClientMessage(envelope(id, WsEventTypes.CLIENT_TURN_SEND, {
        userId, intent: 'FREE_COACH', input,
        agentOptions: { ...agentOptions, lane: 'coach', approvalPolicy: 'never', ...(threadId ? { threadId } : {}) },
      }));
      if (!result.ok) throw result.error;
      const reply = result.value.payload as LiveReply;
      expect(reply.status).toBe('COMPLETED');
      return reply.finalOutput;
    };
    await send('稍后我会练习英语，先只回复好的。');
    const session = gateway.sessionManager.getAgentSession(id, 'coach');
    if (!(session instanceof AcpAgentSession) || !session.threadId) throw new Error('Missing study thread');
    const calls = () => session.listMcpTokens().flatMap(token => gateway.sessionToolBridge.takeRecords(token));
    calls();
    const db = repo.getRawDb();
    const now = Date.now();
    const marker = 'R' + crypto.randomUUID().slice(0, 8);
    const stamp = new Date(now).toISOString();
    const saved = await repo.saveDocument({ id: 'note', userId, language: 'en', title: 'Travel', sourceKind: 'user_import',
      createdAt: stamp, updatedAt: stamp, content: 'We stayed at gate ' + marker + ' until noon.' });
    if (!saved.ok) throw saved.error;
    // Two missed delayed clozes separated by a correct choice, then a successful recognition.
    for (const [days, matched, choice] of [[10,0,0],[8,0,0],[6,1,1],[4,0,0],[2,1,1]] as const) {
      const at = now - days * 86_400_000;
      db.run(`INSERT INTO coach_cloze(user_id,language,thread_id,news_title,source_ref,quote,answer,target_key,
        material_key,issued_at,answered_at,matches_original,changed_material,choices_json)
        VALUES(?,'en',?,'Sample',?,?,'until','until',?,?,?,?,?,?)`, [userId, session.threadId, crypto.randomUUID(),
        'We waited until ' + days + '.', 'wewaiteduntil' + days, at - 1000, at, matched, Number(days !== 10),
        choice ? JSON.stringify(['until','before','after']) : null]);
    }
    const question = await send('根据我的练习情况，现在用本地材料带我做一道到期复习。自动选题型，只给题和出处，等我答。', session.threadId);
    const records = calls();
    const plan = records.find(c => c.ok && c.toolName === 'learning.plan' && (c.args as { prepare?: boolean }).prepare);
    expect(plan?.result).toContain('"stalled"');
    expect(plan?.result).toContain(marker);
    expect(records.some(c => c.ok && c.toolName === 'learning.library' && (c.args as { action?: string }).action === 'cloze')).toBe(true);
    expect(question).toContain(marker);
    expect(question).toContain('____');
    expect(question).not.toMatch(/until/iu);
    await send('until', session.threadId);
    const checked = calls().find(c => c.ok && c.toolName === 'learning.check_cloze');
    expect(checked?.result).toContain('"recovered"');
    expect(checked?.result).toContain('"nextStrategy":"transfer"');
    expect(db.query('SELECT count(*) AS n FROM coach_cloze WHERE answered_at IS NOT NULL').get()).toEqual({ n: 6 });
    expect(repo.practiceHistory(userId, 'en').observations).toBe(0);
  }), 380_000);
