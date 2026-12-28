import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import assert from 'node:assert/strict';

const [path, output] = process.argv.slice(2) as [string, string];
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const empty = repo.listDictionaryPackages();
assert.ok(empty.length > 0 && empty.every(pkg => !pkg.installed));
for (const [id, language, count] of [
  ['kanjium-pitch', 'ja', 123],
  ['custom', 'ko', 100],
  ['oewn-2025', 'en', 0],
  ['kengdic-2021', 'ko', 12],
] as const) {
  db.run(`INSERT INTO dictionary_sources
    (id,language,provider,version,source_url,license_name,license_url,attribution,entry_count,imported_at)
    VALUES (?,?,'old','old','','','','',?,'2026-12-20T00:00:00.000Z')`, [id, language, count]);
}
const update = await repo.updateDictionarySourceConfig('oewn-2025', { enabled: false, priority: 999 });
if (!update.ok) throw update.error;
const packages = repo.listDictionaryPackages();
assert.equal(packages.filter(pkg => pkg.installed).length, 3);
assert.equal(packages.find(pkg => pkg.id === 'oewn-2025')?.enabled, false);
// Compare partial patches and the resulting order on the same committed store.
for (const id of ['base:1', 'oewn-2025:1']) {
  db.run(`INSERT INTO local_dictionary_entries
    (id,language,headword,meanings_json,source_id,source_label,license_note,created_at)
    VALUES (?,'en','orchard','["果园"]',?,'Sample','CC0','2026-12-20T00:00:00.000Z')`,
    [id, id.split(':')[0]!]);
}
const edits = [];
for (const patch of [
  { priority: 0 }, { enabled: true }, { priority: 1 },
  { priority: 999 }, { enabled: false, priority: 0 },
] as const) {
  const { enabled, priority } = repo.listDictionaryPackages().find(p => p.id === 'oewn-2025')!;
  const result = await repo.updateDictionarySourceConfig('oewn-2025', patch);
  if (!result.ok) throw result.error;
  const lookup = await repo.searchLocalDictionary('en', 'orchard');
  if (!lookup.ok) throw lookup.error;
  edits.push({
    edit: { id: 'oewn-2025', expected: { enabled, priority }, ...patch },
    saved: result.value, order: lookup.value.map(e => e.id),
  });
}
assert.deepEqual(edits.map(step => step.order[0]), ['base:1', 'base:1', 'oewn-2025:1', 'oewn-2025:1', 'base:1']);
const restored = await repo.updateDictionarySourceConfig('oewn-2025', { priority: 999 });
if (!restored.ok) throw restored.error;
await Bun.write(output, JSON.stringify({ empty: { packages: empty }, installed: { packages }, edits }));
db.close();
