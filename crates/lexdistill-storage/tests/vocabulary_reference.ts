import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const owner = 'student_web_01';
const chapters = JSON.stringify(['a', 'b'].map((id, i) => ({
  id, title: '课' + id, order: i + 1, startPage: i + 1, endPage: null, status: 'ready',
})));
const word = db.query(`INSERT INTO global_vocabulary
  (id,user_id,language,word,reading,meaning,jlpt_level,created_at,learning_json) VALUES (?,?,?,?,?,?,?,'now',?)`);
word.run('raw', owner, 'ja', '生', 'なま', '生的', 'N4', '{"source":"AI","explanation":"已存讲解"}');
word.run('life', owner, 'ja', '生', 'せい', '生命', null, '{');
word.run('water', owner, 'en', 'water', '', '水', null, null);
word.run('mul', owner, 'ko', '물', '', '水', null, null);
word.run('other', 'other', 'ja', '生', 'なま', '别人的', null, null);
const book = db.query(`INSERT INTO documents
  (id,user_id,language,title,source_kind,content,chapters_json,created_at,updated_at)
  VALUES (?,?,?,?,'TEXTBOOK','',?,'now','now')`);
book.run('one', owner, 'ja', '第一本', chapters);
book.run('two', owner, 'ja', '第二本', '[{"id":"a","title":"缺少字段"}]');
book.run('foreign', 'other', 'ja', '其他档案', chapters);
book.run('english', owner, 'en', '英语教材', chapters);
const source = db.query(`INSERT INTO textbook_vocabulary
  (id,document_id,chapter_id,ord,vocabulary_id,meaning,examples_json,source,part_of_speech,usage_notes,context_note)
  VALUES (?,?,?,1,?,?,?,?, '名词','常用','提示')`);
source.run('r1','one','a','raw','生食','[{"text":"生魚","translation":"生鱼"}]','TEXTBOOK');
source.run('r2','one','b','raw','未经加工','[{"text":1}]','AI');
source.run('r3','two','a','raw','新鲜','{','old');
source.run('r4','foreign','a','raw','越权','[]','TEXTBOOK');
source.run('r5','english','a','raw','跨语种','[]','TEXTBOOK');
const card = db.query(`INSERT INTO flashcards
  (id,user_id,language,vocabulary_id,type,front,back,tags,fsrs) VALUES (?,?,?,?,?,'生','词义','[]','{}')`);
card.run('linked',owner,'ja','raw','VOCABULARY');
card.run('wrong-type',owner,'ja','life','GRAMMAR');
card.run('wrong-owner','other','ja','life','VOCABULARY');
card.run('wrong-lang',owner,'ko','life','VOCABULARY');
type VocabularyScope = NonNullable<Parameters<typeof repo.listVocabulary>[2]>;
const reports: unknown[] = [];
async function read(language: 'en' | 'ja' | 'ko', scope: VocabularyScope = {}, userId = owner) {
  const result = await repo.listVocabulary(userId, language, scope);
  if (!result.ok) throw result.error;
  reports.push({ userId, language, scope, entries: result.value });
  return result.value;
}
const words = await read('ja');
assert.equal(words.length, 2);
const raw = words.find(w => w.id === 'raw');
assert.equal(raw?.cardId, 'linked');
assert.equal(raw.sources.length, 3);
assert.equal(raw.learning?.explanation, '已存讲解');
assert.equal(words.find(w => w.id === 'life')?.collected, false);
assert.equal((await read('ja', { documentId: 'one' }))[0]?.sources.length, 2);
assert.deepEqual((await read('ja', { documentId: 'one', chapterId: 'b' }))[0]?.sources.map(s => s.chapterTitle), ['课b']);
assert.equal((await read('ja', { documentId: 'two' }))[0]?.sources[0]?.chapterTitle, '章节');
assert.deepEqual(await read('ja', { documentId: 'foreign' }), []);
assert.deepEqual(await read('ja', { documentId: 'one', chapterId: 'missing' }), []);
assert.equal((await read('ja', {}, 'other'))[0]?.id, 'other');
assert.equal((await read('en'))[0]?.id, 'water');
assert.equal((await read('ko'))[0]?.id, 'mul');
db.close();
await Bun.write(output, JSON.stringify(reports));
