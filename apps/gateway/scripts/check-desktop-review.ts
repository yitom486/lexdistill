// Driven by the desktop Rust pipe test against a private, temporary database.
import assert from 'node:assert/strict';
import { FlashcardSchema } from '@lexdistill/protocol';

const source = process.argv.includes('--source');
if (source) {
  assert(process.env.LEXDISTILL_DB && process.env.LEXDISTILL_REVIEW_PIPE, 'requires the isolated Rust host');
  await import('../src/sidecar.js');
}
const base = 'http://127.0.0.1:' + process.env.GATEWAY_PORT;
const userId = 'rc3_user';
const url = base + '/api/cards/' + userId;
const post = (endpoint: string, data: object) => fetch(endpoint, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  signal: AbortSignal.timeout(7000),
});
async function check() {
  for (let i = 0; i < 150; ++i) {
    if (await fetch(base + '/api/health', { signal: AbortSignal.timeout(500) }).then(r => r.ok, () => false)) break;
    await Bun.sleep(100);
  }
  const card = { id: '学习卡', userId, type: 'VOCABULARY', language: 'ja', front: '猫', back: '猫咪', tags: [] };
  assert.equal((await post(url, card)).status, 200);
  const get = async () => FlashcardSchema.array().parse(await (await fetch(url + '?lang=ja')).json())[0]!;
  const first = await get();
  const path = url + '/' + encodeURIComponent(card.id) + '/review';
  const input = { rating: 'GOOD', expectedDueAt: first.fsrs.dueAt };
  assert.equal((await post(path, { rating: 'GOOD' })).ok, false);
  const response = await post(path, input);
  assert(response.ok, JSON.stringify(await response.json()));
  assert.equal((await post(path, input)).ok, false);
  const second = await get();
  assert.equal(second.fsrs.reps, 1);
  assert.equal(second.fsrs.learningSteps, 1);
  if (source) {
    const { gatewayServer } = await import('../src/index.js');
    const grade = () => gatewayServer.toolRegistry.execute('flashcards.review',
      { ...input, cardId: card.id, expectedDueAt: second.fsrs.dueAt }, { userId, sessionId: 'fixture' });
    assert((await grade()).ok);
    assert(!(await grade()).ok);
  } else {
    assert((await post(path, { ...input, expectedDueAt: second.fsrs.dueAt })).ok);
  }
  assert.equal((await get()).fsrs.reps, 2);
}
try {
  await check();
  if (source) process.exit(0);
} catch (err) {
  console.error(err);
  process.exit(1);
}
