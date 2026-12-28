import assert from 'node:assert/strict';
import type { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

export async function reference(repo: DrizzleLearnerRepository, user: string, mode: string, dest: string) {
  const api = repo.assessment(user, 'en');
  const db = repo.getRawDb();
  if (mode === 'recommend-open') {
    const paper = api.open(await Bun.file(dest).json());
    assert.equal(paper.count, 3);
    await Bun.write(dest, JSON.stringify(api.todayPractice()));
    return;
  }
  if (mode === 'recommend-submit') {
    const { result: { paperId } } = await Bun.file(dest).json();
    const paper = await api.answer(paperId, {answers:['sings','sings','bad'], revision:0, assistance:'declared-solo'}, 'submit');
    api.change(paperId, {requestId:'dispute', ordinal:0, versionId:paper.items[0]!.versionId, action:'dispute'});
    await Bun.write(dest, JSON.stringify(api.todayPractice()));
    return;
  }
  assert((await repo.updateLearnerProfile(user, {targetLanguage:'en', studyGoal:'IELTS', examTargetScore:7})).ok);
  const at = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
  const backdate = (id: string, days: number) => {
    const time = at(days);
    db.run('UPDATE assessment_papers SET opened_at=?, submitted_at=? WHERE id=?', [time,time,id]);
  };
  const assistance = mode === 'recommend-none' ? 'assisted' : 'declared-solo';
  const tied = mode === 'recommend-tie';
  const file = {label:'Bank', rights:'original' as const, url:null, format:'json' as const,
    text:JSON.stringify(Array.from({length:mode === 'recommend-short' ? 3 : 8}, (_,i) => ({
      language:'en', id:'q'+i, level:tied ? (i<4 ? 'A' : 'a') : null, type:'fill', skillId:'en.grammar.present', prompt:'She ___ well '+i,
      answers:['sings'], explanation:'Third person.',
    })))};
  api.commit(file, api.preview(file).token);
  const waiting = mode === 'recommend-wait';
  const items = api.library().items;
  const origins = (tied ? ['A','a'].map(level => items.find(i => i.level === level)!) : items.slice(0, waiting ? 3 : 1))
    .map(i => i.origins[0]!.id);
  const first = api.open({mode:'exam', requestId:'manual', origins});
  await api.answer(first.id, {answers:origins.map(() => waiting ? 'sings' : 'bad'), revision:0, assistance}, 'submit');
  const check = api.open({mode:'check', requestId:'check'});
  await api.answer(check.id, {answers:['C','B','C'], revision:0, assistance}, 'submit');
  if (mode === 'recommend-transfer' || mode === 'recommend-coach') {
    backdate(first.id, 6);
    backdate(check.id, 6);
    const anchor = at(mode === 'recommend-transfer' ? 4 : 0);
    db.run("INSERT INTO assessment_model_requests VALUES(?,'en','coach1','coach',?,?,'local','fixture',NULL,'completed',?,?,NULL)",
      [user,'a'.repeat(64),'b'.repeat(64),anchor,anchor]);
    const repeat = api.open({mode:'exam', requestId:'again', origins});
    await api.answer(repeat.id, {answers:['sings'], revision:0, assistance}, 'submit');
    backdate(repeat.id, 2);
    const retest = api.open({mode:'check', requestId:'repeat', repeatPaperId:check.id});
    await api.answer(retest.id, {answers:['A','B','C'], revision:0, assistance}, 'submit');
    backdate(retest.id, 2);
  }
  if (mode === 'recommend-transfer') {
    const unused = items[1]!.origins[0]!.externalId;
    api.archive({label:'Saved', rights:'original', url:null, category:'Test', text:'She ___ well '+unused.slice(1)});
  }
  if (mode === 'recommend-excluded') {
    api.change(check.id, {requestId:'pause', ordinal:1, versionId:check.items[1]!.versionId, action:'dispute'});
  }
  if (mode === 'recommend-short') api.open({mode:'check', requestId:'pending'});
  await Bun.write(dest, JSON.stringify({now:Date.now(), profile:api.profile(), next:api.nextPractice(), today:api.todayPractice()}));
}
