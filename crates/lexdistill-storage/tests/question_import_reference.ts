import assert from 'node:assert/strict';
import type { QuestionFile, TargetLanguageCode } from '../../../packages/protocol/src/index.ts';
import type { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

export async function reference(repo: DrizzleLearnerRepository, user: string, mode: string, dest: string) {
  const api = repo.assessment(user, 'en');
  if (mode === 'question-import-resume') {
    const { request, saved, draft } = await Bun.file(dest).json();
    assert.deepEqual(api.open(request), saved);
    assert.deepEqual(await api.answer(saved.id, draft, 'draft'), saved);
    const graded = await api.answer(saved.id, {
      answers: ['A', 'is'], revision: saved.revision, assistance: 'assisted',
    }, 'submit');
    assert(graded.status === 'submitted' && graded.score.earned === 2);
    await Bun.write(dest, JSON.stringify(graded));
    return;
  }
  if (mode === 'question-import-reopen') {
    const { file, token, source, heading } = await Bun.file(dest).json();
    assert.deepEqual(api.archive(source), heading);
    assert.equal(api.archivedMaterial(heading.id).material.text, source.text);
    assert.equal(api.commit(file, token).created, 0);
    const current = api.library().items.flatMap(i => i.origins);
    const updated = current.find(o => o.externalId === 'fill' && o.revision === 3);
    assert(updated);
    const paper = api.open({mode:'exam',requestId:'rust-reopen',origins:[updated.id]});
    const graded = await api.answer(paper.id, { revision:0,answers:['stays'],assistance:'declared-solo' }, 'submit');
    assert(graded.status === 'submitted' && graded.review[0]?.correct);
    await Bun.write(dest,JSON.stringify({library:api.library(), paper:graded, archive:api.archivedCatalog()}));
    return;
  }
  if (mode === 'question-import-commit') {
    const { file, token, stale } = await Bun.file(dest).json();
    assert.throws(() => api.commit({ ...file, label: 'changed' }, token));
    assert.throws(() => repo.assessment('other','en').commit(file, token));
    assert.equal(api.commit(file, token).created, 2);
    assert.equal(api.commit(file, token).created, 0);
    assert.throws(() => api.commit(stale.file, stale.token));
    return;
  }
  const base = { language:'en', id:'fill', type:'fill', skillId:'en.grammar.present',
    prompt:'She ___ here.', answers:['is','lives'], explanation:'Present tense.' };
  const choice = { language:'en', id:'pick', type:'choice', skillId:'en.reading.detail',
    passage:'Jane walks.', prompt:'Who walks?', options:['Jane','Lee'], answer:'A', explanation:'Jane.' };
  const file = (rows: unknown[], label = 'Book'): QuestionFile => ({
    format:'json', label, rights:'authorized', url:'https://example.org/lesson', text:JSON.stringify(rows),
  });
  const save = (input: QuestionFile) => api.commit(input, api.preview(input).token);
  const revised = { ...base, explanation:'Current edition.' };
  save(file([base,choice]));
  save(file([revised]));
  const paused = { ...base, id:'paused', prompt:'They ___ here.' };
  save(file([paused]));
  const db = repo.getRawDb();
  db.run("UPDATE assessment_versions SET state='excluded' WHERE id IN (SELECT version_id FROM assessment_origins WHERE external_id='paused')");
  const samples: Record<string, unknown> = {};
  function add(name:string, input:QuestionFile, language:TargetLanguageCode='en') {
    samples[name] = {file:input,language,preview:repo.assessment(user,language).preview(input)};
  }
  add('history', file([base,choice,paused]));
  add('link', file([revised,choice], 'Other'));
  add('answers', file([{...revised, answers:['  ＬＩＶＥＳ','IS']},
    {...choice,options:['Lee','Jane'],answer:'B'}], 'Other'));
  add('conflict', file([{...base,answers:['is']},{...choice,answer:'B'}], 'Other'));
  add('commit', file([{...base, answers:['stays']},{...base, id:'new', prompt:'She ___ there.'}]));
  add('stale', file([{...base, answers:['works']}]));
  add('invalid', file([null, {}, {...base,id:'bad\0id'}, {...base,language:'ja'}, {...base,skillId:'jp.test'},
    {...base,type:'essay'}, {...base,answers:[]}, {...base,state:'approved'}, {...base,explanation:' '},
    {...choice,answer:'H'}, {...choice,options:['yes','ｙｅｓ']}, {...choice,passage:null},
    {...choice,options:['x']}, {...base,prompt:'🌈'.repeat(501)}, {...base,skillId:'wrong'},
    {...base,prompt:'Other'}, {...base,id:' fill '}, {...base,id:'other',prompt:'  Ｏther '},
    {...base,id:'other',prompt:'Else'}]));
  const header = 'id,language,type,skillId,prompt,A,B,answer,explanation';
  const csv = (text:string):QuestionFile => ({...file([], '  Unit 🍎  '),format:'csv',text});
  add('csv', csv('\uFEFF'+header+'\r\n\r\n' +
    '🍎,en,choice,en.test,"She, too, ___ here.",is,are,A,"The subject is\nsingular."\r\n'+
    'y,en,fill,en.test,"Her ""green"" ___",,,tea|juice,A drink.\r\nwrong,columns\r\n'+
    'a,en,choice,en.test,Test,,,A,Why'));
  add('ja', {...file([]),text:'\uFEFF'+JSON.stringify([{...base,language:'ja',skillId:'jp.test',prompt:'私は___',answers:['猫']}])}, 'ja');
  add('ko', csv(header+'\n k ,ko,fill,ko.test,파란 ___,,,색,색상'), 'ko');
  const batchHeader = header + ',passage';
  const rows = Array.from({length:500}, (_,i) => i+',en,fill,en.test,Question '+i+',,,yes,Why,Passage '+i);
  const spare = 1024*1024 - [batchHeader,...rows].join('\n').length;
  const full = [batchHeader,...rows.map((row,i) =>
    row + 'X'.repeat(Math.floor(spare/500) + Number(i < spare%500)))].join('\n');
  assert.equal(new TextEncoder().encode(full).length, 1024*1024);
  const capacity = csv(full);
  const preview = api.preview(capacity);
  assert.equal(preview.invalid, 0);
  assert.equal(preview.changes, 500);
  samples['capacity'] = {file:capacity, language:'en', preview};
  await Bun.write(dest, JSON.stringify(samples));
}
