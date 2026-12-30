import { expect, it } from 'bun:test';
import { WsEventTypes as events } from '@lexdistill/protocol';
import { GatewayClient } from './gateway-client.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { useGatewayStore } from '../stores/useGatewayStore.js';

it('executes only scoped gateway commands and replies with the real UI outcome', async () => {
  const client = new GatewayClient();
  const before = useStudySessionStore.getState();
  const connection = useGatewayStore.getState();
  const receipts: unknown[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, http) { if (!http.upgrade(req)) return new Response('', { status: 400 }); },
    websocket: {
      message(ws, data) {
        const request = JSON.parse(String(data));
        const sessionId = 'ws1';
        if (request.type === events.CLIENT_SESSION_INIT) {
          ws.send(JSON.stringify({ type: events.AGENT_TURN_COMPLETED, sessionId, payload: { status: 'INITIALIZED' } }));
        } else if (request.type === events.CLIENT_TURN_SEND) {
          const send = (payload: object) => ws.send(JSON.stringify({
            type: events.AGENT_TOOL_CALL, turnId: request.id, sessionId, payload,
          }));
          send({ toolName: 'ui.navigate', callId: 'nav', clientCommand: true, args: { target: 'CARDS' } });
          send({ toolName: 'ui.navigate', callId: 'agent', args: { target: 'TODAY' } });
          send({ toolName: 'ui.present', callId: 'invalid', clientCommand: true, args: { questions: [] } });
        } else if (request.type === events.CLIENT_TOOL_RESULT) receipts.push(request.payload);
      },
    },
  });
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 100 && !ready(); i++) await Bun.sleep(10);
    expect(ready()).toBe(true);
  };
  try {
    client.configure({ url: 'ws://127.0.0.1:' + server.port });
    client.connect();
    await wait(() => !!client.getSessionId());
    client.sendTurnStream({ input: 'cards', intent: 'FREE_COACH', onDelta() {}, onComplete() {} });
    await wait(() => receipts.length >= 2);
    expect(receipts).toEqual([
      { callId: 'nav', toolName: 'ui.navigate', ok: true },
      { callId: 'invalid', toolName: 'ui.present', ok: false },
    ]);
    expect(useStudySessionStore.getState().activeTab).toBe('CARDS');
  } finally {
    client.stop();
    await server.stop(true);
    useStudySessionStore.setState(before);
    useGatewayStore.setState(connection);
  }
});

it('drops foreign frames and refuses malformed terminal receipts on the active socket', async () => {
  const before = useGatewayStore.getState();
  const client = new GatewayClient();
  const deltas: string[] = [];
  const done: string[] = [];
  const errors: unknown[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, http) { if (!http.upgrade(req)) return new Response('', { status: 400 }); },
    websocket: {
      message(ws, raw) {
        const req = JSON.parse(String(raw));
        if (req.type === events.CLIENT_SESSION_INIT)
          return void ws.send(JSON.stringify({ type: events.AGENT_TURN_COMPLETED, sessionId: 'ws1',
            payload: { status: 'INITIALIZED' } }));
        const emit = (sessionId: string, type: string, payload: object) =>
          ws.send(JSON.stringify({ type, sessionId, turnId: req.id, payload }));
        emit('foreign', events.AGENT_TEXT_DELTA, { delta: 'foreign' });
        emit('ws1', events.AGENT_TEXT_DELTA, { lane: 'learning', delta: 'other lane' });
        emit('ws1', events.AGENT_TEXT_DELTA, { lane: 'coach', delta: 'own' });
        emit('ws1', events.AGENT_TURN_COMPLETED, { lane: 'coach', status: 'COMPLETED' });
      },
    },
  });
  try {
    client.configure({ url: 'ws://127.0.0.1:' + server.port });
    client.connect();
    for (let i = 0; i < 100 && !client.getSessionId(); i++) await Bun.sleep(10);
    expect(client.sendTurnStream({ input: 'hello', intent: 'FREE_COACH',
      onDelta: delta => deltas.push(delta), onComplete: data => done.push(data.finalOutput),
      onError: error => errors.push(error) })).toBeTrue();
    for (let i = 0; i < 100 && !done.length && !errors.length; i++) await Bun.sleep(10);
    expect(deltas).toEqual(['own']);
    expect(done).toEqual([]);
    expect(errors).toHaveLength(1);
    client.disconnect();
    expect(useGatewayStore.getState().sessionId).toBeNull();
  } finally {
    client.stop();
    await server.stop(true);
    useGatewayStore.setState(before);
  }
});

it('reconnects with a single receipt request, never resubmits the prompt or advances a queue', async () => {
  const before = useGatewayStore.getState();
  const client = new GatewayClient();
  const token = crypto.randomUUID();
  let opens = 0, sends = 0;
  let recovery: unknown;
  let turnId: string | undefined;
  const results: string[] = [];
  const errors: unknown[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, http) { if (!http.upgrade(req)) return new Response('', { status: 400 }); },
    websocket: {
      message(ws, raw) {
        const req = JSON.parse(String(raw));
        if (req.type === events.CLIENT_SESSION_INIT) {
          opens++;
          recovery = req.payload.recover;
          const recovered = opens === 2 ? [{ turnId, sessionId: 'ws1', payload: {
            status: 'COMPLETED', source: 'agent', outcome: 'streamed', finalOutput: 'confirmed',
            lane: 'coach', queueRemaining: 3,
          } }] : [];
          ws.send(JSON.stringify({ type: events.AGENT_TURN_COMPLETED, sessionId: 'ws' + opens,
            payload: { status: 'INITIALIZED', recoveryToken: opens === 1 ? token : crypto.randomUUID(), recovered } }));
        } else {
          sends++;
          turnId = req.id;
          ws.close();
        }
      },
    },
  });
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 140 && !ready(); i++) await Bun.sleep(10);
    expect(ready()).toBeTrue();
  };
  try {
    client.start({ url: 'ws://127.0.0.1:' + server.port });
    client.connect();
    await wait(() => client.getSessionId() === 'ws1');
    client.sendTurnStream({ input: 'private message', intent: 'FREE_COACH', onDelta() {},
      onComplete: data => results.push(data.finalOutput + '/' + data.queueRemaining + '/' + data.recovered),
      onError: e => errors.push(e) });
    await wait(() => sends === 1 && !client.getSessionId());
    client.connect();
    await wait(() => client.getSessionId() === 'ws2');
    expect(recovery).toEqual({ token, sessionId: 'ws1', turns: [{ turnId, lane: 'coach' }] });
    expect(results).toEqual(['confirmed/3/true']);
    expect(errors).toEqual([]);
    expect(sends).toBe(1);
  } finally {
    client.stop();
    await server.stop(true);
    useGatewayStore.setState(before);
  }
});

it('starts a fresh connection on account change without claiming the old pending receipt', async () => {
  const before = useGatewayStore.getState();
  const client = new GatewayClient();
  const owners: string[] = [];
  const errors: unknown[] = [];
  const replies: string[] = [];
  const claims: unknown[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, http) { if (!http.upgrade(req)) return new Response('', { status: 400 }); },
    websocket: {
      message(ws, raw) {
        const req = JSON.parse(String(raw));
        if (req.type !== events.CLIENT_SESSION_INIT) return ws.close();
        owners.push(req.payload.userId);
        if (req.payload.recover) claims.push(req.payload.recover);
        ws.send(JSON.stringify({ type: events.AGENT_TURN_COMPLETED, sessionId: 'ws' + owners.length,
          payload: { status: 'INITIALIZED', recoveryToken: crypto.randomUUID() } }));
      },
    },
  });
  try {
    client.start({ url: 'ws://127.0.0.1:' + server.port, userId: 'first' });
    client.connect();
    for (let i = 0; i < 100 && !client.isConnected; i++) await Bun.sleep(10);
    expect(client.sendTurnStream({ input: 'private', onDelta() {},
      onComplete: data => replies.push(data.finalOutput), onError: error => errors.push(error) })).toBeTrue();
    for (let i = 0; i < 100 && client.getSessionId(); i++) await Bun.sleep(10);
    expect(client.getSessionId()).toBeNull();
    expect(errors).toHaveLength(0);
    client.start({ userId: 'second' });
    for (let i = 0; i < 100 && !client.isConnected; i++) await Bun.sleep(10);
    expect(client.getSessionId()).toBe('ws2');
    expect(owners).toEqual(['first', 'second']);
    expect(claims).toEqual([]);
    expect(replies).toEqual([]);
    expect(errors).toHaveLength(1);
  } finally {
    client.stop();
    await server.stop(true);
    useGatewayStore.setState(before);
  }
});
