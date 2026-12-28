import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { DictionaryLookupTool } from '../../../apps/gateway/src/modules/dictionary/tools/dictionary-lookup-tool.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const userId = 'student_web_01';
const stamp = '2026-01-01T00:00:00.000Z';
db.run('DELETE FROM local_dictionary_entries');
for (const [lang,word,reading] of [['ja','食べる','たべる'],['en','walk',''],['ko','한국어','한구거']] as const) {
  db.run(`INSERT INTO local_dictionary_entries(id,language,headword,reading,meanings_json,source_label,license_note,created_at)
    VALUES(?,?,?,?,'["释义"]','test','test',?)`,[lang,lang,word,reading||null,stamp]);
  for (const i of [1,2,3]) db.run(`INSERT INTO term_examples(id,language,term_key,headword,sentence,translation,created_at)
    VALUES(?,?,?,?,?,'译文',?)`, [lang+i,lang,word+'\u0001'+reading,word,word+i,stamp]);
}
for (const [id,owner,kind] of [['mine',userId,'upload'],['foreign','other','upload'],['public','other','curriculum_textbook']] as const) {
  db.run(`INSERT INTO documents(id,user_id,title,source_kind,content,created_at,updated_at)
    VALUES(?,?,'doc',?,'text',?,?)`,[id,owner,kind,stamp,stamp]);
}
db.run('VACUUM INTO ?', [path]);
const tool = new DictionaryLookupTool(repo);
const cases = [];
for (const [language,query,documentId] of [
  ['ja','食べる','mine'],['ja','食べる','public'],['ja','食べる','foreign'],['ja','空 白/?',''],
  ['en','walked',''],['ko','한국어',''],['en','unknown',''],
] as const) {
  const result = await tool.execute({language,query,...(documentId?{documentId,quote:query}:{})},{userId, sessionId:'test'});
  if (!result.ok) throw result.error;
  cases.push({language,query,documentId:documentId||null, ...result.value});
}
const examples = [];
for (const [language,headword,reading] of [['ja','食べる','たべる'],['en','walk',''],['ko','한국어','한구거']] as const) {
  const result = await repo.getTermExamples({language,headword,reading,meanings:[]});
  if (!result.ok) throw result.error;
  examples.push({language,headword,reading,examples:result.value});
}
const history = db.query('SELECT language,query,hit_count,top_entry_id FROM dictionary_search_history ORDER BY rowid').all();
const audit = db.query('SELECT language,term_key,document_id,quote FROM term_occurrences ORDER BY rowid').all();
await Bun.write(output,JSON.stringify({cases,examples,history,audit}));
db.close();
