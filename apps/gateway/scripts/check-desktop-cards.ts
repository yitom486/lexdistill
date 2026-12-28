import assert from 'node:assert/strict';
import { z } from 'zod';
import { FlashcardSchema } from '@lexdistill/protocol';

const userId = 'student_web_01';
const draft = z.object({
  id: z.string(),
  headword: z.string(),
  userId: z.literal(userId),
  language: z.literal('ko'),
  status: z.string(),
});

// Exercise the compiled sidecar and the source Gateway via the same public requests.
export async function checkCardHttp(base: string) {
  const root = base + '/api/flashcards';
  const request = (url: string, body: object, method = 'POST') =>
    fetch(url, {
      method,
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(7000),
    });
  const post = async (url: string, body: object, method = 'POST') => {
    const response = await request(url, body, method);
    const data: unknown = await response.json();
    assert(response.ok, JSON.stringify(data));
    return data;
  };
  const entry = { headword: '공부', meanings: ['学习'], reading: '공부' };
  const result = z
    .object({ rendered: z.object({ frontHtml: z.string() }) })
    .parse(await post(root + '/preview', { entry }));
  assert(result.rendered.frontHtml.includes(entry.headword));
  const proposal = { drafts: [{ ...entry, language: 'ko', source: 'agent', userId }] };
  const propose = root + '/drafts/propose';
  const rows = z.object({ drafts: draft.array() });
  const created = rows.parse(await post(propose, proposal)).drafts;
  assert.equal(created.length, 1);
  assert.deepEqual(await post(propose, proposal), { drafts: [] });
  const list = root + '/drafts/' + userId;
  const url = list + '/' + created[0]!.id;
  await post(url, { meanings: ['学习！'] }, 'PATCH');
  const accepted = z
    .object({ cardId: z.string(), draft: draft.extend({ status: z.literal('accepted') }) })
    .parse(await post(url + '/accept', {}));
  assert(!(await request(url + '/accept', {})).ok);
  assert(!(await request(url + '/dismiss', {})).ok);
  const saved = rows.parse(await (await fetch(list + '?lang=ko&status=accepted&limit=1')).json());
  assert.equal(saved.drafts[0]?.id, created[0]!.id);
  const cards = base + '/api/cards/' + userId;
  const deck = FlashcardSchema.array().parse(await (await fetch(cards + '?lang=ko')).json());
  assert.equal(deck.find((c) => c.id === accepted.cardId)?.back, '学习！');
  const mark = cards + '/' + accepted.cardId + '/studied';
  assert.deepEqual(await post(mark, {}), await post(mark, {}));
}

// A second reader uses the standalone Gateway implementation on the exact
// same SQLite fixture. No model or external dictionary service is involved.
export async function checkCardTools() {
  const { drizzleRepo: repo, gatewayServer } = await import('../src/index.js');
  const { DrizzleLearnerRepository } = await import('../src/infrastructure/drizzle-learner-repository.js');
  const { FlashcardsDueTool } = await import('../src/modules/flashcards/tools/flashcards-due-tool.js');
  const path = process.env.LEXDISTILL_DB;
  assert(path && repo.nativeCards);
  const reference = new DrizzleLearnerRepository(path);
  const db = repo.getRawDb();
  const context = { userId, sessionId: 'card-parity' };
  const invoke = (name: string, args: unknown) =>
    gatewayServer.toolRegistry.execute('flashcards.' + name, args, context);
  try {
    for (const language of ['en', 'ja', 'ko'] as const) {
      assert((await repo.updateLearnerProfile(userId, { targetLanguage: language })).ok);
      for (const [index, dueAt] of ['2099-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'].entries()) {
        const card = {
          id: '001-' + language + index,
          userId,
          language,
          type: 'VOCABULARY',
          front: '学',
          back: 'learn',
          tags: [],
          fsrs: { state: 'NEW', stability: 0, difficulty: 0, reps: 0, lapses: 0, dueAt },
        } as const;
        assert((await repo.saveCard({ ...card, tags: [] })).ok);
      }
      const result = await invoke('due', { userId, limit: 1 });
      assert(result.ok);
      const expected = await new FlashcardsDueTool(reference).execute(
        { userId, language, limit: 1 },
        context
      );
      assert(expected.ok && expected.value[0]?.id === '001-' + language + '1');
      assert.deepEqual(result, expected);
      assert.deepEqual(
        await repo.getDueCards(userId, 500, { language }),
        await reference.getDueCards(userId, 500, { language })
      );
      assert.deepEqual(
        await repo.countDueCards(userId, language),
        await reference.countDueCards(userId, language)
      );
      const mark = await repo.markCardStudied(userId, '001-' + language + '1');
      assert(mark.ok);
      assert.deepEqual(await repo.markCardStudied(userId, mark.value.cardId), mark);
      assert.deepEqual(
        await repo.getFlashcard(userId, mark.value.cardId),
        await reference.getFlashcard(userId, mark.value.cardId)
      );
    }
    const entry = {
      headword: '山<&>',
      reading: 'やま',
      pitchPositions: [0, 2],
      meanings: ['山', 'mountain'],
      tags: ['x'],
    };
    const inlineFormat = {
      id: 'coach-demo',
      name: 'demo',
      entryType: 'term',
      fields: { Word: '{expression}', Details: '{pitch-graph}{glossary}' },
      frontTemplate: '{{Word}}',
      backTemplate: '{{FrontSide}} {{Details}}',
      css: ' '.repeat(9000),
      templateVersion: 0,
      userModified: true,
    };
    for (const request of [{ entry }, { entry, inlineFormat }]) {
      const result = await invoke('render', request);
      assert(result.ok, JSON.stringify(result));
      assert.deepEqual(result, await reference.previewCardFormat(request));
    }
    assert(!(await invoke('render', { entry, formatId: 'absent-format' })).ok);
    assert.deepEqual(db.query("SELECT id FROM anki_card_formats WHERE id='coach-demo'").all(), []);
    assert((await reference.saveCardFormat(inlineFormat)).ok);
    const saved = { entry, formatId: 'coach-demo' };
    assert.deepEqual(await invoke('render', saved), await reference.previewCardFormat(saved));
    const sentence = {
      language: 'ja',
      kind: 'sentence',
      headword: '駅です。'.repeat(24),
      source: 'agent',
      meanings: ['是车站'],
    };
    const propose = () => invoke('draft_propose', { userId, drafts: [sentence] });
    const pair = await Promise.all([propose(), propose()]);
    assert(pair.every((r) => r.ok));
    const pending = await reference.listCardDrafts(userId, 'ja');
    assert(pending.ok && pending.value.length === 1);
    const d = pending.value[0]!;
    assert.equal(d.kind, 'sentence');
    assert.equal(d.headword, sentence.headword);
    assert((await repo.updateCardDraft(userId, d.id, { meanings: ['编辑后'] })).ok);
    assert.deepEqual(await propose(), { ok: true, value: [] });
    const accept = () => invoke('draft_accept', { userId, draftId: d.id });
    assert.equal((await Promise.all([accept(), accept()])).filter((r) => r.ok).length, 1);
    const listed = await invoke('drafts_list', { userId, status: 'accepted' });
    assert.deepEqual(listed, await reference.listCardDrafts(userId, 'ja', 'accepted'));
    assert.deepEqual(db.query('SELECT type,back FROM flashcards WHERE front=?').all(sentence.headword), [
      { type: 'SENTENCE', back: '编辑后' },
    ]);
    assert.deepEqual(
      db.query('SELECT headword FROM encountered_terms WHERE headword=?').all(sentence.headword),
      []
    );
    const discard = await repo.proposeCardDrafts([
      { userId, language: 'ja', headword: '入場', source: 'agent', meanings: ['进入'] },
    ]);
    assert(discard.ok);
    assert((await invoke('draft_dismiss', { userId, draftId: discard.value[0]!.id })).ok);
    assert.deepEqual(
      await invoke('drafts_list', { userId, status: 'dismissed' }),
      await reference.listCardDrafts(userId, 'ja', 'dismissed')
    );
    db.run(`INSERT INTO local_dictionary_entries(id,language,headword,meanings_json,source_label,license_note,created_at)
      VALUES('coach-dict','en','fieldwork','["实地研究"]','test','fixture','now')`);
    const collect = (callId = 'first') =>
      gatewayServer.toolRegistry.execute(
        'flashcards.collect',
        { userId, entryId: 'coach-dict' },
        { ...context, callId }
      );
    const count = () =>
      db
        .query(
          "SELECT exposure_count AS n FROM encountered_terms WHERE user_id=? AND language='en' AND headword='fieldwork'"
        )
        .get(userId);
    const first = await collect();
    assert(first.ok, JSON.stringify(first));
    const collection = z.object({ created: z.boolean(), card: FlashcardSchema });
    const created = collection.parse(first.value);
    assert(created.created);
    const grade = await invoke('review', {
      cardId: created.card.id,
      rating: 'GOOD',
      expectedDueAt: created.card.fsrs.dueAt,
    });
    assert(grade.ok);
    const again = await collect();
    assert(again.ok);
    const repeat = collection.parse(again.value);
    assert(!repeat.created);
    assert.equal(repeat.card.id, created.card.id);
    assert.equal(repeat.card.fsrs.reps, 1);
    assert.deepEqual(count(), { n: 1 });
    assert((await collect('another')).ok);
    assert.deepEqual(count(), { n: 2 });
  } finally {
    reference.getRawDb().close();
  }
}
