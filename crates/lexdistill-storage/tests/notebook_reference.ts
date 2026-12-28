import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { isQuestionAllowed, resolveStudyGate } from '../../../packages/learner-core/src/skill-gate.ts';

const [path, dest] = process.argv.slice(2);
assert(path && dest);
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const user = 'student_web_01';
assert((await repo.getLearnerProfile(user)).ok);
for (const [id, owner, language] of [['m',user,'en'],['j',user,'ja'],['other','other','en']] as const) {
  db.run('INSERT INTO mistakes VALUES(?,?,?,?,?,?,?,?,NULL,0,0,0)', [
    id, owner, language, 'q', JSON.stringify({ content:'Hello',correctAnswer:'old' }), 'No',
    JSON.stringify({correctAnswer:'Yes',explanation:'feedback'}), '2026-12-18T00:00:00Z',
  ]);
}
const original = await repo.getMistakes(user,{language:'en'});
assert(original.ok && original.value.length === 1);
const retries = [];
for (const correct of [true,false,true,true]) {
  const result = await repo.retryMistake(user,'m',correct);
  assert(result.ok);
  retries.push(result.value);
}
db.run("UPDATE mistakes SET retry_count=0,consecutive_correct=0,is_resolved=0,last_retried_at=NULL WHERE id='m'");
db.run('DELETE FROM study_activity_logs');
const expected: Record<string, unknown> = { retries, mistake:original.value[0]?.id };
let index=0;
for (const language of ['ja','en','ko'] as const) {
  const prefix = language === 'ja' ? 'jp' : language;
  const gate = await resolveStudyGate(repo,user,language,null);
  if (language === 'ja') {
    const locked = [...gate.lessons].find(id => id === 'jp.particle.destination_ni' || id === 'jp.particle.ni_vs_de');
    assert(locked);
    expected['locked'] = locked;
  }
  const skill = prefix+'.reading.test';
  for (const [owner,testedSkill,difficulty] of [
    [user,skill,1],['default_user',skill,1],['other',skill,1],[user,skill,5],
    [user,language==='en'?'ko.review':'en.review',1],
    [user,language==='en'?'en.grammar.inversion':skill,1],
    [user,language === 'ja' ? String(expected['locked']) : Array.from(gate.lessons)[0] ?? skill,1],
  ] as const) {
    const id = 'q'+(++index);
    db.run("INSERT INTO quiz_questions(id,user_id,language,type,category,prompt,content,correct_answer,explanation,tested_skill_id,difficulty,created_at) VALUES(?,?,?,'FILL_IN_BLANK','unit','Answer','Hello','Hi','greeting',?,?,?)",
      [id,owner,language,testedSkill,difficulty,new Date(index*1000).toISOString()]);
  }
  const rows = await repo.getQuestions(user,undefined,language);
  assert(rows.ok);
  expected[language] = rows.value.filter(q => isQuestionAllowed(String(q.testedSkillId),Number(q.difficulty),gate.level,gate)).map(q => q.id);
}
await Bun.write(dest,JSON.stringify(expected));
db.close();
