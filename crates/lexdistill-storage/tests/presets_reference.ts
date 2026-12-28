import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { listPresets, resolvePreset, type ResolvePresetInput } from '../../../apps/gateway/src/modules/question-generation/presets.ts';

const [path, result] = process.argv.slice(2);
assert(path && result && !await Bun.file(path).exists());
const user = 'student_web_01';
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
assert((await repo.updateLearnerProfile(user, {targetLanguage:'ja'})).ok);
for (const lang of ['en','ja','ko'] as const) assert((await repo.getLearnerProfile(user, lang)).ok);
const now = new Date().toISOString();
const mistake = db.query(`INSERT INTO mistakes(id,user_id,language,question_id,question,last_user_submission,last_grading,
  recorded_at,retry_count,consecutive_correct,is_resolved) VALUES (?,?,?,? ,?,'answer','{}',?,0,0,?)`);
for (const [id,owner,lang,skill,resolved] of [
  ['m1',user,'en','en.listening',0], ['m2',user,'en','en.listening.news',0],
  ['m3',user,'en','en.listeningComprehension',0], ['m4',user,'en','en.listening',1],
  ['m5',user,'ja','en.listening',0], ['m6','other','ja','ja.listening',0],
  ['m7',user,'ko','ko.listening.dialogue',0], ['m8',user,'ja','ja.listening',1],
] as const) mistake.run(id,owner,lang,id,JSON.stringify({testedSkillId:skill}),now,resolved);
const document = db.query(`INSERT INTO documents(id,user_id,title,source_kind,language,content,created_at,updated_at)
  VALUES (?,?,'Book','PDF',?,'text',?,?)`);
for (const [id,owner,lang] of [['a',user,'en'],['b',user,'en'],['c',user,'ko'],['d','other','ja']] as const) {
  document.run(id,owner,lang,now,now);
}
const suggestions = await Promise.all([undefined, 'en', 'ja', 'ko'].map(lang => repo.suggestGenerationPreset(user,lang)));
const empty = await repo.suggestGenerationPreset('no-profile');
assert.equal(suggestions[0]?.language,'ja');
assert.equal(suggestions[1]?.presetId,'listening-focus');
assert.match(suggestions[1]!.reasons[2]!, /2 项/);
assert.equal(suggestions[2]?.presetId,'comprehensive');
assert.equal(suggestions[3]?.targetLevel,'TOPIK_1');

const audio = {providerId:'test',modelId:'voice',maleVoice:'m',femaleVoice:'f',narratorVoice:'n',speed:1.25,timeoutMs:1000};
const base = {presetId:'comprehensive',language:'en',targetLevel:'B1',modelId:'model',audio} as const;
const presets = listPresets();
const inputs: ResolvePresetInput[] = [
  ...presets.flatMap(p => ([
    {...base, presetId:p.id}, {...base, presetId:p.id, language:'ja', targetLevel:'N2'},
    {...base, presetId:p.id, language:'ko', targetLevel:'TOPIK_5'},
  ] satisfies ResolvePresetInput[])),
  {...base, categoryCounts:{GRAMMAR:3,LISTENING:4}, listeningModes:{DIALOGUE:2}},
  {...base, listeningModes:{PASSAGE:2,DIALOGUE:0}},
  {...base, categoryCounts:{LISTENING:0}, audio:undefined},
  {...base, categoryCounts:{LISTENING:0}, listeningModes:{NEWS:0}},
  {...base, categoryCounts:{LISTENING:20}, listeningModes:{NEWS:18}},
  {...base, presetId:'vocab-grammar',categoryCounts:{VOCABULARY:97}},
  {...base, presetId:'reading-cloze',categoryCounts:{LISTENING:1},listeningModes:{PASSAGE:1}},
  {...base, modelId:' model ',audio:{...audio,narratorVoice:' n '}},
];
const cases = inputs.map(input => {
  const resolved = resolvePreset(input);
  const {presetId,presetVersion,blueprint,budgetNote,config} = resolved;
  const {categoryCounts,listeningModes} = input;
  return {
    input:{...input,presetVersion}, adjustment:{presetId,presetVersion,categoryCounts,listeningModes}, resolved,
    preview:{presetId,presetVersion,blueprint,budgetNote,maxAudio:config.maxAudio,maxAudioAttempts:config.maxAudioAttempts},
  };
});
await Bun.write(result, JSON.stringify({suggestions,empty,cases}));
await Bun.write(path, db.serialize());
db.close();
