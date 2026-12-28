import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { analyzeApkg } from '../../../apps/gateway/src/modules/flashcards/application/apkg-import.ts';
import { buildStoredZip } from '../../../apps/gateway/src/modules/flashcards/application/apkg-export.ts';

const [root, mode] = process.argv.slice(2);
assert.ok(root);
if (mode === 'read') {
  const result = await analyzeApkg(new Uint8Array(await Bun.file(join(root, 'output.apkg')).arrayBuffer()), 'output.apkg');
  if (!result.ok) throw result.error;
  assert.equal(result.value.noteCount, 1);
  assert.deepEqual(result.value.decks, [{name: '练习', noteCount: 1}]);
  assert.deepEqual(result.value.models[0]?.ankiFields, ['Expression', 'Reading', 'Meaning', 'Sentence', 'Pitch']);
} else {
  const db = new Database(':memory:');
  db.run('CREATE TABLE col(models TEXT, decks TEXT); CREATE TABLE cards(nid INTEGER,did INTEGER); CREATE TABLE notes(id INTEGER PRIMARY KEY,mid INTEGER,tags TEXT,flds TEXT);');
  db.prepare('INSERT INTO col VALUES (?,?)').run(JSON.stringify({
    1: {name:'Basic',flds:['Front','Back','Other'].map(name=>({name})),
      tmpls:[{qfmt:'{{Front}}',afmt:'{{type:Back}}<script>bad()</script>{{Card}}'}],css:''},
  }), JSON.stringify({1:{name:'A'},2:{name:'B'}}));
  const fields = ['<b>water</b>\x1f水 [sound:t.mp3]<img src="missing.png">', 'rain\x1f雨', 'water\x1fagain', '  \x1fempty'];
  for (const [index, text] of fields.entries()) {
    db.prepare('INSERT INTO notes VALUES (?,1,?,?)').run(index,'extra',text);
    db.prepare('INSERT INTO cards VALUES (?,?)').run(index,index === 1 ? 2 : 1);
  }
  const bytes = buildStoredZip([{name:'collection.anki2',data:new Uint8Array(db.serialize())},
    {name:'media',data:new TextEncoder().encode('{"0":"t.mp3"}')},{name:'0',data:new Uint8Array([73,68,51,42])}]);
  db.close();
  const result = await analyzeApkg(bytes,'legacy.apkg');
  if (!result.ok) throw result.error;
  await Bun.write(join(root,'legacy.apkg'),bytes);
  await Bun.write(join(root,'expected.json'),JSON.stringify(result.value));
}
