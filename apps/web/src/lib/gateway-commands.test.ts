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
