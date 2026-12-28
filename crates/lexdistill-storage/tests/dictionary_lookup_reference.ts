import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { installDictionaryPackage, KENGDIC_SOURCE_ID } from '../../../apps/gateway/src/modules/dictionary/application/dictionary-packages.ts';

const [path, output] = process.argv.slice(2) as [string, string];
assert.ok(path && output && path !== output, 'Expected separate database and result paths');
assert.ok(!await Bun.file(path).exists() && !await Bun.file(output).exists(), 'Only fresh fixture paths are allowed');
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
db.run('DELETE FROM local_dictionary_entries');
const stamp = '2026-12-20T00:00:00.000Z';
for (const [id, provider, enabled, priority] of [
  ['off', 'Disabled', 0, 999], ['top', 'Top', 1, 8], ['dict', 'Dictionary', 1, 0],
  ['freq', '頻度', 1, 0], ['long', '123456789012345😀', 1, 0],
] as const) {
  db.run(`INSERT INTO dictionary_sources
    (id,language,provider,version,source_url,license_name,license_url,attribution,imported_at,enabled,priority)
    VALUES (?,'ja',?,'1','','','','',?,?,?)`, [id, provider, stamp, enabled, priority]);
}

type Language = 'en' | 'ja' | 'ko';
function entry(id: string, language: Language, headword: string, reading = '', romanization = '', meaning = 'sample') {
  // The legacy source column is deliberately different from the ID prefix.
  db.run(`INSERT INTO local_dictionary_entries
    (id,language,headword,reading,romanization,meanings_json,pronunciation_json,part_of_speech,
     source_id,source_label,license_note,created_at)
    VALUES (?,?,?,?,?,?,'{"pitch":[1,2]}','noun','off','Label','CC BY',?)`,
    [id, language, headword, reading || null, romanization, JSON.stringify([meaning, 7, '释义']), stamp]);
}
entry('top:1:a', 'ja', '日本語', 'にほんご', 'nihongo');
entry('dict:1', 'ja', '日本', 'にほん', 'nihon');
entry('dict:2', 'ja', '日本', 'にっぽん', 'nippon');
entry('legacy', 'ja', '日記', 'にっき', 'nikki');
entry('unknown:1', 'ja', '日光', 'にっこう', 'nikko');
entry('off:1', 'ja', '日没', 'にちぼつ', 'nichibotsu');
entry('dict:3', 'ja', '同音', 'どうおん');
entry('dict:4', 'ja', '同音', 'どうおん');
entry('off:limited', 'ja', '制限一');
entry('zzz:limited', 'ja', '制限二');
entry('en:1', 'en', "Reader's", 'reader', 'nihon');
entry('en:2', 'en', 'Read', '', 'read');
entry('ko:1', 'ko', '한국어', '한구거', 'hangugeo');
entry('ko:2', 'ko', '책', '', 'chaek');
db.run("UPDATE local_dictionary_entries SET meanings_json='bad',pronunciation_json='{',part_of_speech='' WHERE id='ko:2'");
for (let i = 0; i < 55; i++) entry('page:' + i, 'en', 'page' + i);
for (const [term, reading, source, value] of [
  ['日本', '', 'generic', 1], ['日本', 'にほん', 'freq', 3.5],
  ['日本', 'にほん', 'long', 5], ['日本', 'にほん', 'a', 7],
  ['日本', 'にほん', 'b', 7], ['日本', 'にほん', 'c', 8],
  ['同音', 'どうおん', 'freq', 12],
  ['日記', '', 'freq', 0], ['日光', '', 'freq', null],
] as const) {
  db.run(`INSERT INTO dictionary_term_meta (term,reading,language,source_id,freq_value,updated_at)
    VALUES (?,?,'ja',?,?,?)`, [term, reading, source, value, stamp]);
}

for (const [lang, value] of [['en', 98], ['ko', 2]] as const) {
  entry(lang + ':homograph', lang, 'shared');
  db.run(`INSERT INTO dictionary_term_meta (term,reading,language,source_id,freq_value,updated_at)
    VALUES ('shared','',?,?,?,?)`, [lang, lang + '-rank', value, stamp]);
}

// Exercise the real importer and its integrity threshold without downloading a dictionary.
const tsv = Array.from({ length: 50_000 }, (_, i) => `${i}\t단어${i}\t\tword ${i}; entry`).join('\n');
const installed = await installDictionaryPackage(
  db, KENGDIC_SOURCE_ID, Object.assign(async () => new Response(tsv), { preconnect: fetch.preconnect }),
);
if (!installed.ok) throw installed.error;
assert.equal(installed.value.entryCount, 50_000);

// FTS uses the existing insert trigger. Include decoys that must lose to earlier stages.
entry('off:bake', 'en', 'bake');
entry('dict:decoy', 'en', 'decoy', '', '', 'walked baked runs');
entry('dict:f1', 'en', 'sparrow', '', '', 'bird bird bird garden 秋天 café soft song');
entry('dict:f2', 'en', 'finch', '', '', 'bird garden 秋天 café soft song');
entry('top:f3', 'en', 'lark', '', '', 'bird');
entry('off:f4', 'en', 'thrush', '', '', 'bird hidden canopy canopy canopy');
entry('dict:f7', 'en', 'eagle', '', '', 'a raptor perched beneath the canopy of trees');
entry('dict:f5', 'en', 'wren', '', '', 'chapter chapter chapter');
entry('dict:f6', 'en', 'novel', '', '', 'one short chapter about writing and books');
entry('dict:ja', 'ja', '雀', 'すずめ', '', 'bird garden 秋天');
entry('dict:ko', 'ko', '참새', '', '', 'bird garden 秋天');
db.run(`INSERT INTO dictionary_term_meta (term,reading,language,source_id,freq_value,updated_at)
  VALUES ('finch','','en','freq',12,?)`, [stamp]);

// Seed all stages before the first query so both readers see the same rows.
for (const [id, lang, word, reading, pos] of [
  ['en:run', 'en', 'run', '', 'v'], ['en:run-n', 'en', 'run', '', 'n'],
  ['en:go', 'en', 'go', '', 'verb'], ['en:story', 'en', 'story', '', 'noun'],
  ['en:happy', 'en', 'happy', '', 'a'], ['en:walk', 'en', 'walk', '', 'v'],
  ['off:walked', 'en', 'walked', '', 'v'], ['en:went-home', 'en', 'went home', '', ''],
  ['ja:food', 'ja', '食べる', 'たべる', '一段动词'],
  ['ja:write', 'ja', '書く', 'かく', 'Godan verb'], ['ja:can', 'ja', '書ける', '', '动词'],
  ['ja:multi', 'ja', '書く', '書ける', '动词'], ['top:wrong', 'ja', '書く', '', '名词'],
  ['ja:unknown', 'ja', '角', 'かく', ''], ['ja:noun', 'ja', '格', 'かく', '名詞'],
  ['ko:eat', 'ko', '먹다', '', '动词'], ['ko:cold', 'ko', '춥다', '', '形容词'],
  ['ko:go', 'ko', '가다', '', '动词'], ['ko:enter', 'ko', '들어가다', '', '动词'],
  ['ko:pear', 'ko', '배', '', '名词'], ['ko:work', 'ko', '일하다', '', 'verb'],
] as const) {
  entry(id, lang, word, reading);
  db.run('UPDATE local_dictionary_entries SET part_of_speech=? WHERE id=?', [pos, id]);
}
db.run(`INSERT INTO dictionary_term_meta (term,reading,language,source_id,freq_value,updated_at)
  VALUES ('書く','','ja','freq',1,?),('書ける','','ja','freq',99,?)`, [stamp, stamp]);

const cases = [];
for (const [language, query, limit] of [
  ['ja', '日', 20], ['ja', 'にほん', 20], ['ja', '  NiHoN  ', 20], ['ja', 'にっぽん', 50],
  ['ja', '日没', 20], ['ja', '同音', 20], ['ja', '制限', 1], ['ja', '制限', 2], ['ja', '日', 1], ['ja', '日本', 2],
  ['en', 'shared', 20], ['ko', 'shared', 20],
  ['en', 'READ', 20], ['en', "r's", 20], ['en', 'nihon', 20], ['en', 'page', 0],
  ['en', 'page', 100], ['en', 'page_', 5], ['en', '\uFEFFread\u3000', 10],
  ['ko', '한국', 20], ['ko', '구거', 20], ['ko', 'GuGE', 20], ['ko', '책', 20],
  ['ko', '단어49999', 20], ['ko', '단어', 51], ['ko', '%', 20], ['ko', '   ', 20],
] as const) {
  const result = await repo.searchLocalDictionary(language, query, limit);
  if (!result.ok) throw result.error;
  const entries = result.value;
  if (query === '日' && limit === 20) {
    assert.deepEqual(entries.map(e => e.id), ['top:1:a', 'legacy', 'dict:2', 'dict:1', 'unknown:1']);
    assert.deepEqual(entries[3]?.frequencies?.map(f => f.source), ['頻度', 'long', 'a', 'b']);
  } else if (query === '日没' || (query === '制限' && limit === 1) || !query.trim()) {
    assert.equal(entries.length, 0);
  } else {
    assert.ok(entries.length, query);
  }
  if (query === 'shared') {
    assert.deepEqual(entries[0]?.frequencies, [{ source: language + '-rank', value: language === 'en' ? 98 : 2 }]);
  }
  if (query === 'page') assert.equal(entries.length, limit === 0 ? 1 : 50);
  if (query === '制限' && limit === 2) assert.deepEqual(entries.map(e => e.id), ['zzz:limited']);
  if (query === '단어49999') assert.deepEqual(entries[0]?.meanings, ['word 49999', 'entry']);
  if (query === '단어') assert.equal(entries.length, 50);
  cases.push({ language, query, limit, entries, kind: entries.length ? 'direct' : 'none' });
}

for (const [language, query] of [
  ['en', 'runs'], ['en', ' RUNNING '], ['en', 'stories'], ['en', 'happier'],
  ['en', 'went'], ['en', 'gone'], ['en', 'walked'],
  ['ja', '食べた'], ['ja', 'たべて'], ['ja', '食べていました'], ['ja', 'かかない'], ['ja', '書けない'],
  ['ko', '들어갔다'], ['ko', '갔어요'], ['ko', '추워요'], ['ko', '안 배'], ['ko', '일해요'], ['ko', '먹었어요'],
] as const) {
  const result = await repo.searchLocalDictionary(language, query, 20);
  if (!result.ok) throw result.error;
  const entries = result.value;
  if (query === 'walked') assert.deepEqual(entries, []); // disabled direct hit must not reveal "walk"
  else if (query === 'went') {
    assert.deepEqual(entries.map(e => e.id), ['en:went-home']);
    assert.equal(entries[0]?.inflectionNote, undefined);
  } else {
    assert.ok(entries.length > 0 && entries.every(e => e.inflectionNote), query);
  }
  if (query === 'runs') {
    assert.match(entries.find(e => e.id === 'en:run')!.inflectionNote!, /三单·动词/);
    assert.match(entries.find(e => e.id === 'en:run-n')!.inflectionNote!, /复数·名词/);
  }
  if (query === 'かかない') assert.deepEqual(entries.map(e => e.id), ['ja:write', 'ja:unknown', 'ja:noun']);
  if (query === '書けない') {
    assert.deepEqual(entries.map(e => e.id), ['top:wrong', 'ja:multi', 'ja:can', 'ja:write']);
    assert.match(entries[0]!.inflectionNote!, /仅供参考/);
    assert.match(entries[1]!.inflectionNote!, /「書ける」/);
    assert.match(entries[3]!.inflectionNote!, /ない形\+可能形/);
  }
  const kind = !entries.length ? 'none' : query === 'went' ? 'direct' : 'inflection';
  cases.push({ language, query, limit: 20, entries, kind });
}
for (const [language, query, limit, expected] of [
  ['en', 'bird', 20, ['top:f3', 'dict:f2', 'dict:f1']],
  ['en', 'garden bird', 20, ['dict:f2', 'dict:f1']],
  ['en', ' "bird"*  :(garden)^+- ', 20, ['dict:f2', 'dict:f1']],
  ['en', 'bird\u3000garden 秋天 café soft absent', 20, ['dict:f2', 'dict:f1']],
  ['en', 'bird OR garden', 20, []], ['en', 'bird cafe', 20, []],
  ['en', '"*:()^+-', 20, []], ['en', 'hidden', 20, []],
  // BM25 selects the candidates before source filtering. Do not backfill a disabled hit.
  ['en', 'canopy', 1, []], ['en', 'canopy', 2, ['dict:f7']],
  ['en', 'walked', 20, []], ['en', 'baked', 20, []],
  ['en', 'chapter', 20, ['dict:f5', 'dict:f6']], ['en', 'chapter', 0, ['dict:f5']],
  ['ja', '秋天', 20, ['dict:ja']], ['ko', '秋天', 20, ['dict:ko']],
  ['ja', 'すずめ garden', 20, ['dict:ja']], ['ko', 'word 49999', 20, null],
  ['ja', 'sample', 20, null], ['en', 'sample', 99, null],
] as const) {
  const result = await repo.searchLocalDictionary(language, query, limit);
  if (!result.ok) throw result.error;
  const entries = result.value;
  if (expected) assert.deepEqual(entries.map(e => e.id), expected, query);
  else if (language === 'ko') assert.deepEqual(entries.map(e => e.headword), ['단어49999']);
  else if (language === 'en') assert.equal(entries.length, 50);
  else assert.ok(entries.length > 0);
  assert.ok(entries.every(e => !e.inflectionNote && e.language === language));
  cases.push({ language, query, limit, entries, kind: entries.length ? 'fullText' : 'none' });
}
await Bun.write(output, JSON.stringify(cases));
db.close();
