import { z } from 'zod';
import { desktopReviewPipe } from '../bootstrap/desktop-review.js';
import { DictionaryLookupTool } from '../modules/dictionary/tools/dictionary-lookup-tool.js';
import { expect, test } from 'bun:test';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { LearningEncountersTool } from '../modules/dictionary/tools/learning-encounters-tool.js';

const userId = 'student_web_01';
const context = { userId, sessionId: 'dictionary' };

test('learning.encounters never reads another learner from tool input', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  try {
    const result = await new LearningEncountersTool(repo).execute({ userId: 'other' }, context);
    expect(!result.ok && result.error.code).toBe('E_TOOL_INPUT');
  } finally {
    repo.getRawDb().close();
  }
});

test('desktop dictionary validates replies and never retries missing receipts through SQLite', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const sent: string[] = [];
  const pipe = desktopReviewPipe('d'.repeat(32), (line) => sent.push(line));
  repo.nativeDictionary = pipe.dictionary;
  const lookup = new DictionaryLookupTool(repo);
  const input = lookup.schema.parse({ language: 'ja', query: '空' });
  const reply = (action: string, data: unknown, owner = userId) => {
    const line = sent.at(-1)!;
    const frame = z.object({ id: z.string() }).parse(JSON.parse(line.slice(line.indexOf('{'))));
    pipe.receive(
      '@review ' +
        JSON.stringify({ id: frame.id, study: { operation: 'studyDictionary', userId: owner, action, data } })
    );
  };
  try {
    expect(await repo.listEncounteredTerms('other', 'ja')).toEqual({ ok: true, value: [] });
    expect(sent).toHaveLength(0);
    const preview = lookup.execute(input, { ...context, referenceOnly: true });
    expect(sent).toHaveLength(1);
    reply('search', []);
    expect((await preview).ok).toBeTrue();
    const history = repo.getDictionarySearchHistory(userId, 'ja');
    reply('history', { userId, language: 'en', items: [] });
    expect((await history).ok).toBeFalse();
    const terms = repo.listEncounteredTerms(userId, 'ja');
    reply('terms', { userId, language: 'ja', terms: [] }, 'other');
    expect((await terms).ok).toBeFalse();
    const hot = new LearningEncountersTool(repo).execute({ userId }, context);
    reply('hot', { language: 'ja', seen: 1, collected: 1, uncollectedHot: 1, hot: [] });
    expect((await hot).ok).toBeFalse();
    const patch = repo.updateDictionarySourceConfig('pkg', { enabled: false });
    reply('configure', { id: 'pkg', enabled: true, priority: 1 });
    expect((await patch).ok).toBeFalse();
    const query = lookup.execute(input, context);
    reply('lookup', { language: 'ja', query: '空', entries: [] });
    const failed = await query;
    expect(!failed.ok && failed.error.code).toBe('E_DICTIONARY_UNCONFIRMED');
    pipe.close();
    const disconnected = await lookup.execute(input, context);
    expect(!disconnected.ok && disconnected.error.code).toBe('E_DICTIONARY_NOT_SENT');
    expect(repo.getRawDb().query('SELECT id FROM dictionary_search_history').all()).toEqual([]);
    expect(repo.getRawDb().query('SELECT id FROM term_occurrences').all()).toEqual([]);
  } finally {
    pipe.close();
    repo.getRawDb().close();
  }
});
