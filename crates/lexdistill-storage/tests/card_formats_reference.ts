import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { BUILTIN_CARD_FORMATS, type AnkiCardFormat } from '../../../packages/flashcards/src/render/card-templates.ts';
import { narrowCardSourceEntry } from '../../../packages/flashcards/src/card-preview.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
db.run('DELETE FROM anki_card_formats');
db.run('VACUUM INTO ?', [path]);
const builtin = BUILTIN_CARD_FORMATS.find(f => f.id === 'study-basic')!;
const draft: AnkiCardFormat = {
  ...builtin, id: 'my-card', name: '测试卡片', templateVersion: 0, userModified: true,
  fields: { Word: '{expression}', Info: '{reading} {pitch-accent} {pitch-graph}',
    Body: '{glossary}', Text: '{sentence}', TagsList: '{tags}', Source: '{url}',
    Extra: '{audio}{furigana}{frequency}', Blank: '' },
  frontTemplate: '{{#Word}}{{^Blank}}{{Word}}{{/Blank}}{{/Word}} {{hint:Info}} {{cloze:Text}} {{Tags}}',
  backTemplate: '{{FrontSide}} {{text:Body}} {{cloze:Text}} {{Deck}} {{Subdeck}} {{None}} {{^Tags}}no tags{{/Tags}}',
};
const entries = [
  { headword: '食べる', reading: 'たべる', meanings: ['eat', '  ', 'live'], pitchLabel: '⓪', pitchPositions: [0, 1] },
  { headword: "A&<字>\"'", reading: 'きゃっきゅー&', meanings: ['a<b', 'C&D'], sentence: '{{c1::word::hint}} / {{c2::two}}',
    pitchLabel: '②', pitchPositions: [2], frequency: 9, tags: ['tag', 'r&d'], sourceUrl: 'https://example.org/?a&b' },
  { headword: '비', meanings: [] },
  { headword: 'x'.repeat(130), meanings: Array(26).fill('test'), reading: 'コーヒー', pitchPositions: [1], tags: ['one'] },
];
const previews = [];
for (const inlineFormat of [undefined, draft, {
  ...draft, fields: { Word: '{unknown}{unknown}' }, frontTemplate: '{{#Word}}{{type:Word}}', backTemplate: '{{/Missing}}',
}, { ...draft, frontTemplate: '{{Missing}}' }]) {
  for (const entry of entries) {
    const request = { ...(inlineFormat ? { inlineFormat } : { formatId: builtin.id }), entry };
    const res = await repo.previewCardFormat({ ...request, entry: narrowCardSourceEntry(entry)! });
    if (!res.ok) throw res.error;
    previews.push({ request, expected: res.value });
  }
}
const initial = await repo.listCardFormats();
if (!initial.ok) throw initial.error;
const edit = { ...builtin, name: '新名称', css: '.word { font-weight: normal }' };
const saved = await repo.saveCardFormat(edit);
if (!saved.ok) throw saved.error;
const added = await repo.saveCardFormat(draft);
if (!added.ok) throw added.error;
const reset = await repo.resetCardFormat(builtin.id);
if (!reset.ok) throw reset.error;
const final = await repo.listCardFormats();
if (!final.ok) throw final.error;
await Bun.write(output, JSON.stringify({ initial: initial.value, edit, saved: saved.value, draft,
  added: added.value, reset: reset.value, final: final.value, previews }));
db.close();
