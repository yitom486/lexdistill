import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { LearningContentTool } from '../../../apps/gateway/src/modules/learning-content/public.ts';
import { updateKanaPracticeMemory } from '../../../packages/learner-core/src/kana-adaptive.ts';
import assert from 'node:assert/strict';

const [path, dest] = process.argv.slice(2);
assert(path && dest);
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const userId = 'student_web_01';
const now = 1800000000000;
const tool = new LearningContentTool(repo);
db.run('DELETE FROM local_dictionary_entries');
const insert = db.prepare(`INSERT INTO local_dictionary_entries
  (id,language,headword,reading,meanings_json,source_label,license_note,created_at)
  VALUES (?,?,?,?,?,'sample','test','today')`);
for (const [id,language,word,reading] of [
  ['hir','ja','水','みず'], ['kat','ja','パン','パン'], ['bad','ja','a','a'],
  ['kor','ko','학교',null], ['latin','ko','school',null],
] as const) insert.run(id,language,word,reading,JSON.stringify(['one','two','three','four']));
const ctx = { userId, sessionId:'test' };
const ja = await tool.execute({ action:'generate_kana_words', language:'ja', count:2, script:'KATAKANA' },ctx);
const ko = await tool.execute({ action:'generate_hangul_words', language:'ko', count:2 },ctx);
assert(ja.ok && ko.ok && ja.value.kanaWords?.length === 2 && ko.value.hangulWords?.length === 1);
assert((await repo.getLearnerProfile(userId)).ok);
let memory: ReturnType<typeof updateKanaPracticeMemory> | undefined;
const answers = [false, false, true, true, true];
for (const [i,answer] of answers.entries()) {
  assert((await repo.recordKanaPractice(userId,'kana_a',answer,'HIRAGANA')).ok);
  memory = updateKanaPracticeMemory(memory,answer,new Date(now + i * 60000));
  assert((await repo.recordHangulPractice(userId,'hangul_g',true,'CONSONANT')).ok);
}
const metrics = db.query('SELECT skill_id,language,name,proficiency,total_attempts,correct_attempts,consecutive_errors,status FROM skill_metrics WHERE user_id=? ORDER BY skill_id').values(userId);
assert.equal(metrics.length,2);
await Bun.write(dest, JSON.stringify({ answers, memory, metrics, ja:ja.value.kanaWords, ko:ko.value.hangulWords }));
db.close();
