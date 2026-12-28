import assert from 'node:assert/strict';
import { z } from 'zod';
import type { AgentAdapter, AgentSession } from '@lexdistill/agent-runtime';
import { ok } from '@lexdistill/shared';

const userId = 'student_web_01';
const entries = z.object({
  entries: z.object({ id: z.string(), language: z.string(), headword: z.string() }).array(),
});
const hits = z.object({ query: z.string(), hitCount: z.number() }).array();

export async function checkDictionaryHttp(base: string) {
  const api = async (path: string, method = 'GET', body?: object) => {
    const response = await fetch(base + '/api/' + path, {
      method,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(7000),
    });
    const result: unknown = await response.json();
    assert(response.ok, JSON.stringify(result));
    return result;
  };
  const packages = z
    .object({ packages: z.object({ id: z.string(), installed: z.boolean() }).array().min(1) })
    .parse(await api('dictionary/packages'));
  assert(packages.packages.some((p) => p.id === 'oewn-2025'));
  for (const [language, word] of [
    ['ja', '食べる'],
    ['en', 'school'],
    ['ko', '학교'],
  ] as const) {
    const path = 'dictionary/' + language + '?q=' + encodeURIComponent(word);
    const history = 'dictionary/history/' + userId + '?lang=' + language;
    const terms = 'encountered-terms/' + userId + '?lang=' + language;
    const before = await api(history);
    const preview = entries.parse(await api(path));
    assert(
      preview.entries.some((e) => e.headword === word && e.language === language),
      JSON.stringify(preview)
    );
    assert.deepEqual(await api(history), before);
    const groups = z
      .object({ words: z.unknown().array() })
      .array()
      .parse(await api('wordlists/' + userId + '?lang=' + language));
    assert(groups.some((g) => g.words.length));
    const bankId = language === 'ja' ? 'ja-kana-starter' : language + '-starter';
    const vocab = 'vocabulary/' + userId;
    const picked = await api(vocab + '/daily-pick', 'POST', {
      bankId,
      lang: language,
      count: 3,
      order: 'sequential',
    });
    const batch = z
      .object({
        words: z.object({ entryId: z.string() }).array().length(3),
        pick: z.object({ bankId: z.literal(bankId), returned: z.literal(3) }),
      })
      .parse(picked);
    assert.equal(new Set(batch.words.map((w) => w.entryId)).size, 3);
    const saved = z
      .object({ card: z.object({ vocabularyId: z.string(), id: z.string() }) })
      .parse(await api(vocab + '/entries/' + batch.words[0]!.entryId + '/collect', 'POST'));
    const words = z
      .object({ id: z.string(), cardId: z.string().optional() })
      .array()
      .parse(await api(vocab + '?lang=' + language));
    assert(words.some((w) => w.id === saved.card.vocabularyId && w.cardId === saved.card.id));
    const linked = z
      .object({ card: z.object({ id: z.string() }), created: z.literal(false) })
      .parse(await api(vocab + '/' + saved.card.vocabularyId + '/collect', 'POST', {}));
    assert.equal(linked.card.id, saved.card.id);
    const learner = path + '&userId=' + userId;
    assert.deepEqual(entries.parse(await api(learner)), preview);
    assert.deepEqual(entries.parse(await api(learner)), preview);
    const recent = hits.parse(await api(history));
    assert.equal(recent[0]?.query, word);
    assert.equal(recent.filter((x) => x.query === word).length, 1);
    assert.equal(recent[0]?.hitCount, preview.entries.length);
    const seen = z
      .object({
        userId: z.literal(userId),
        language: z.literal(language),
        headword: z.string(),
        lookupCount: z.number(),
      })
      .array()
      .parse(await api(terms));
    assert(seen.some((e) => e.headword === preview.entries[0]?.headword && e.lookupCount >= 2));
    const backfill = 'encountered-terms/' + userId + '/backfill?lang=' + language;
    await api(backfill, 'POST');
    assert.deepEqual(await api(backfill, 'POST'), { terms: 0, occurrences: 0 });
  }
  const miss = z.object({
    externalLookup: z.object({ provider: z.literal('OJAD'), opensExternally: z.literal(true) }),
  });
  miss.parse(await api('dictionary/ja?q=zzxunknownzzx&userId=' + userId));
}

export async function checkDictionaryTools(base: string) {
  const { drizzleRepo: repo, gatewayServer } = await import('../src/index.js');
  const { DrizzleLearnerRepository } = await import('../src/infrastructure/drizzle-learner-repository.js');
  const { LearningEncountersTool } =
    await import('../src/modules/dictionary/tools/learning-encounters-tool.js');
  const path = process.env.LEXDISTILL_DB;
  assert(path && repo.nativeDictionary);
  const reference = new DrizzleLearnerRepository(path);
  const db = repo.getRawDb();
  const context = { userId, sessionId: 'lexicon-parity' };
  const lookup = { language: 'en', query: 'skyward', documentId: 'ready-book', quote: 'Gaze skyward.' };
  const invoke = (callId: string, changes: Partial<typeof lookup> = {}, referenceOnly = false) =>
    gatewayServer.toolRegistry.execute(
      'dictionary.lookup',
      { ...lookup, ...changes },
      { ...context, callId, referenceOnly }
    );
  try {
    db.run(`INSERT INTO dictionary_sources (id,language,provider,version,source_url,license_name,license_url,attribution,imported_at)
     VALUES ('oewn-2025','en','Test','1','','','','','2026-12-20T00:00:00.000Z')`);
    db.run(`INSERT INTO local_dictionary_entries(id,language,headword,meanings_json,source_label,license_note,created_at)
      VALUES('oewn-2025:test','en','skyward','["向上"]','test','fixture','2026-12-20T00:00:00.000Z')`);
    const endpoint = base + '/api/dictionary/packages';
    for (const enabled of [false, true]) {
      const response = await fetch(endpoint + '/oewn-2025', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, priority: 9 }),
        signal: AbortSignal.timeout(7000),
      });
      assert.deepEqual(await response.json(), { id: 'oewn-2025', enabled, priority: 9 });
      assert.deepEqual(await repo.dictionaryPackages(), ok(reference.listDictionaryPackages()));
      assert.deepEqual(
        await repo.searchLocalDictionary('en', 'skyward'),
        await reference.searchLocalDictionary('en', 'skyward')
      );
      if (!enabled) assert.deepEqual(await repo.searchLocalDictionary('en', 'skyward'), ok([]));
    }
    const signals = () => db.query("SELECT id FROM dictionary_search_history WHERE query='skyward'").all();
    assert((await invoke('preview', {}, true)).ok);
    assert.equal(signals().length, 0);
    const first = await invoke('learner');
    assert(first.ok, JSON.stringify(first));
    assert.deepEqual(await invoke('learner'), first);
    assert(!(await invoke('learner', { quote: 'Other quote' })).ok);
    assert.equal(signals().length, 1);
    assert((await invoke('private', { documentId: 'private-book' })).ok);
    assert.equal(signals().length, 2);
    assert.deepEqual(
      db.query("SELECT document_id,quote FROM term_occurrences WHERE quote='Gaze skyward.'").all(),
      [{ document_id: 'ready-book', quote: 'Gaze skyward.' }]
    );
    assert((await invoke('new-call')).ok);
    for (const [language, query] of [
      ['en', 'school'],
      ['ko', '학교'],
      ['ja', '食べた'],
    ] as const) {
      assert.deepEqual(
        await repo.searchLocalDictionary(language, query),
        await reference.searchLocalDictionary(language, query)
      );
      assert.deepEqual(
        await repo.listWordlists(userId, language),
        await reference.listWordlists(userId, language)
      );
      assert.deepEqual(
        await repo.getDictionarySearchHistory(userId, language),
        await reference.getDictionarySearchHistory(userId, language)
      );
      assert.deepEqual(
        await repo.listEncounteredTerms(userId, language),
        await reference.listEncounteredTerms(userId, language)
      );
      const sample = await repo.sampleLocalDictionaryEntries(language, 3);
      assert(sample.ok && sample.value.length === 3 && sample.value.every((e) => e.language === language));
      const args = { userId, language, minExposures: 2, limit: 1 };
      const hot = await gatewayServer.toolRegistry.execute('learning.encounters', args, context);
      assert.deepEqual(hot, await new LearningEncountersTool(reference).execute(args, context));
    }
    const lesson = { documentId: 'parity', chapterId: 'a' };
    const vocab = await repo.listVocabulary(userId, 'ja', lesson);
    assert(
      vocab.ok && vocab.value.length === 1 && vocab.value[0]?.id === 'parity-word',
      JSON.stringify(vocab)
    );
    assert.deepEqual(vocab, await reference.listVocabulary(userId, 'ja', lesson));
    const saveWord = (chapterId: string) =>
      repo.collectGlobalVocabulary(userId, 'parity-word', { ...lesson, chapterId });
    assert(!(await saveWord('b')).ok);
    const card = await saveWord('a');
    assert(card.ok && card.value.created && card.value.card.back === '早晨', JSON.stringify(card));
    assert.deepEqual(await saveWord('a'), ok({ ...card.value, created: false }));
    assert(!(await saveWord('b')).ok);
    assert.deepEqual(
      await repo.listVocabulary(userId, 'ja', lesson),
      await reference.listVocabulary(userId, 'ja', lesson)
    );
    const { pickDailyWords } = await import('../src/modules/dictionary/application/daily-pick.js');
    for (const [lang, bankId] of [
      ['ja', 'ja-n5-core'],
      ['en', 'en-starter'],
      ['ko', 'ko-starter'],
    ] as const) {
      const req = { lang, bankId, count: 6, order: 'sequential' as const };
      assert.deepEqual(
        await repo.nativeDictionary.dailyPick(req),
        await pickDailyWords(reference, userId, lang, req)
      );
      const unknown = await repo.nativeDictionary.dailyPick({ ...req, courseUnitId: 'missing-unit' });
      assert(!unknown.ok && unknown.error.code === 'E_INVALID_INPUT');
    }
    const term = { language: 'en', headword: 'skyward', meanings: ['向上'] };
    const cold = await repo.getTermExamples(term);
    assert(!cold.ok && cold.error.code === 'E_EXAMPLES_NO_ADAPTER');
    const examples = [{ sentence: 'Gaze skyward.', translation: '向上看。' }];
    const session: AgentSession = {
      sessionId: 'test-examples',
      send: async function* () {
        yield { type: 'TEXT_DELTA', delta: JSON.stringify({ examples }) };
        yield { type: 'COMPLETED' };
      },
      submitToolResult: async () => ok(undefined),
      submitApproval: async () => ok(undefined),
      steer: async () => ok(undefined),
      interrupt: async () => ok(undefined),
      close: async () => ok(undefined),
    };
    const adapter: AgentAdapter = {
      id: 'fixture',
      name: 'fixture',
      createSession: async () => ok(session),
      resumeSession: async () => ok(session),
    };
    assert.deepEqual(
      await repo.getTermExamples(term, adapter),
      ok(examples.map((e) => ({ ...e, cached: false })))
    );
    assert.deepEqual(await repo.getTermExamples(term), await reference.getTermExamples(term));
    const cached = await fetch(base + '/api/dictionary/examples?lang=en&headword=skyward', {
      signal: AbortSignal.timeout(7000),
    });
    assert.deepEqual(await cached.json(), { examples: examples.map((e) => ({ ...e, cached: true })) });
  } finally {
    reference.getRawDb().close();
  }
}
