import assert from 'node:assert/strict';
import { z } from 'zod';
import { WsEventTypes } from '@lexdistill/protocol';
import { desktopFixture, userId } from './desktop-fixture-api.js';

async function connect(base: string, who: string, targetLanguage: 'ja' | 'en' = 'ja') {
  const socket = new WebSocket(base.replace('http:', 'ws:') + '/ws');
  const changes: string[] = [];
  const initialized = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('Agent session timeout'));
    }, 6000);
    socket.addEventListener('open', () =>
      socket.send(
        JSON.stringify({
          version: '1.0',
          id: crypto.randomUUID(),
          sessionId: 'init',
          type: WsEventTypes.CLIENT_SESSION_INIT,
          payload: { userId: who, targetLanguage, targetLevel: 'N3' },
          timestamp: Date.now(),
        })
      )
    );
    socket.addEventListener('message', (evt) => {
      const value = z
        .object({ type: z.string(), payload: z.record(z.unknown()) })
        .parse(JSON.parse(String(evt.data)));
      if (value.payload['status'] === 'INITIALIZED') {
        clearTimeout(timer);
        resolve(value.payload);
      }
      if (value.type === WsEventTypes.AGENT_QUEUE_CHANGED) changes.push(String(value.payload['sessionId']));
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('Agent WS failed'));
    });
  });
  return { socket, changes, initialized };
}
export async function checkAgentHttp(base: string) {
  const api = desktopFixture(base);
  const status = z
    .object({ available: z.literal(true), message: z.string() })
    .parse(await api('agent/status'));
  assert(status.message.includes('桌面'));
  const sessions = 'agent/sessions';
  const active = sessions + '/coach';
  const queue = active + '/queue';
  const list = z.object({
    sessions: z.object({ id: z.string(), name: z.string() }).array(),
    nextCursor: z.string().nullable(),
  });
  const view = async (s = '') => list.parse(await api(sessions + s));
  assert.deepEqual(
    (await view()).sessions.map((s) => s.id),
    ['coach', 'previous']
  );
  const first = await view('?limit=1');
  assert.equal(first.nextCursor, 'coach');
  assert.equal((await view('?cursor=' + first.nextCursor)).sessions[0]?.id, 'previous');
  for (const denied of ['foreign', 'tutor', 'hidden']) {
    await api(sessions + '/' + denied + '/items', undefined, 400);
    await api(sessions + '/' + denied + '/queue', { message: 'not allowed' }, 400);
  }
  assert.deepEqual(await api(active + '/items?limit=1'), {
    items: [{ turnId: 'coach:t0', type: 'assistant_message', createdAt: 2, text: 'done' }],
    nextCursor: null,
  });
  assert.deepEqual(await api(active + '/items?limit=0'), { items: [], nextCursor: null });
  const history = z
    .object({ items: z.array(z.object({ text: z.string(), type: z.string() })) })
    .parse(await api(sessions + '/previous/items?limit=100'));
  assert.equal(history.items.length, 100);
  assert(history.items.every((turn) => turn.type === 'user_message' && turn.text === '\u0001'.repeat(4000)));
  await api(active + '/name', { name: 'New coach' });
  assert.equal((await view('?q=new')).sessions[0]?.name, 'New coach');
  // The first WS frame may contain defaults from a fresh WebView after a DB restore.
  const readActive = async () =>
    z
      .object({
        profile: z.object({
          targetLanguage: z.string(),
          overallLevel: z.string(),
          studyGoal: z.string(),
          updatedAt: z.string(),
        }),
      })
      .parse(await api('profile/' + userId)).profile;
  const before = await readActive();
  const owner = await connect(base, userId, before.targetLanguage === 'ja' ? 'en' : 'ja');
  try {
    assert.deepEqual(await readActive(), before);
    z.object({
      session: z.object({
        userId: z.literal(userId),
        targetLanguage: z.literal(before.targetLanguage),
        targetLevel: z.literal(before.overallLevel),
      }),
      profile: z.object({
        targetLanguage: z.literal(before.targetLanguage),
        profile: z.object({ userId: z.literal(userId), studyGoal: z.literal(before.studyGoal) }),
        dailyTask: z.object({ userId: z.literal(userId), language: z.literal(before.targetLanguage) }),
      }),
    }).parse(owner.initialized);
    const foreign = await connect(base, 'another');
    try {
      z.object({
        session: z.object({
          userId: z.literal('another'),
          targetLanguage: z.literal('ja'),
          targetLevel: z.literal('N3'),
        }),
      }).parse(foreign.initialized);
      const item = z.object({ id: z.string(), text: z.string() });
      const a = item.parse(await api(queue, { message: 'first' }));
      const b = item.parse(await api(queue, { message: 'x'.repeat(3999) + '😀' }));
      assert.equal(b.text, 'x'.repeat(3999) + '…');
      await api(queue + '/' + a.id, undefined, 200, 'DELETE');
      await api(queue + '/' + a.id, undefined, 400, 'DELETE');
      assert.deepEqual(item.array().parse(z.object({ items: item.array() }).parse(await api(queue)).items), [
        b,
      ]);
      await api(active + '/archive', {});
      await api(queue, undefined, 400);
      await api(active + '/items', undefined, 400);
      assert.deepEqual(
        (await view()).sessions.map((s) => s.id),
        ['previous']
      );
      for (let i = 0; i < 80 && owner.changes.length < 4; i++) await Bun.sleep(10);
      assert.deepEqual(owner.changes, Array(4).fill('coach'));
      assert.deepEqual(foreign.changes, []);
    } finally {
      foreign.socket.close();
    }
  } finally {
    owner.socket.close();
  }
}
