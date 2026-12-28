import { expect, test } from 'bun:test';
import { WsEventTypes } from '@lexdistill/protocol';
import { desktopReviewPipe } from '../bootstrap/desktop-review.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { createWebsocketHandlers, type GatewayWsData } from '../transport/websocket/websocket-handler.js';

test('桌面初始化拿不到已保存的档案时关闭连接，不能按界面默认值切换学习语种', async () => {
  const userId = 'student_web_01';
  const repo = new DrizzleLearnerRepository(':memory:');
  const gateway = new GatewayServer(repo);
  const calls: unknown[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), (line) => {
    const { id, input } = JSON.parse(line.slice(line.indexOf('{')));
    calls.push(input);
    pipe.receive('@review ' + JSON.stringify({ id, error: 'database' }));
  });
  gateway.nativeAgent = pipe.agent(gateway.acpLedger);
  const server = Bun.serve<GatewayWsData>({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, listener) {
      if (!listener.upgrade(req, { data: {} })) return new Response(null, { status: 400 });
    },
    websocket: createWebsocketHandlers(gateway),
  });
  try {
    const before = await repo.updateLearnerProfile(userId, { targetLanguage: 'ja', studyGoal: 'JLPT_N2' });
    expect(before.ok).toBeTrue();
    const socket = new WebSocket('ws://127.0.0.1:' + server.port);
    const reply = Promise.withResolvers<unknown>();
    const closed = Promise.withResolvers<number>();
    const timer = setTimeout(() => socket.close(), 2500);
    try {
      socket.onclose = (event) => {
        closed.resolve(event.code);
        reply.resolve(null);
      };
      socket.onmessage = (event) => reply.resolve(JSON.parse(String(event.data)));
      socket.onopen = () =>
        socket.send(
          JSON.stringify({
            version: '1.0',
            id: 'init',
            sessionId: 'new',
            type: WsEventTypes.CLIENT_SESSION_INIT,
            timestamp: Date.now(),
            payload: { userId, targetLanguage: 'en', targetLevel: 'B1' },
          })
        );
      expect(await reply.promise).toMatchObject({ type: WsEventTypes.AGENT_ERROR });
      expect(await closed.promise).toBe(1011);
      expect(calls).toEqual([{ operation: 'studyAnalysis', userId }]);
      expect(await repo.getLearnerProfile(userId)).toEqual(before);
    } finally {
      clearTimeout(timer);
      socket.close();
    }
  } finally {
    await server.stop(true);
    pipe.close();
    await gateway.telemetry.shutdown();
    repo.getRawDb().close();
  }
});
