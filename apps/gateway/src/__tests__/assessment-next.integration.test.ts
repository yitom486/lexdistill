import { expect, it } from 'bun:test';
import { TodayPracticeSchema } from '@lexdistill/protocol';
import { LearningPlanTool } from '../transport/tools/learning-plan-tool.js';
import { assessmentFixture } from './assessment-fixture.js';

const detail = 'en.reading.detail';
const second = 'en.reading.inference';
function setup() {
  const fixture = assessmentFixture();
  const { request, repo } = fixture;
  const service = repo.assessment('tester','en');
  const add = (skillId: string, prefix: string, count: number, level = 'B1') => {
    const file = { format: 'json' as const, rights: 'original' as const, url: null, label: prefix,
      text: JSON.stringify(Array.from({ length: count }, (_, i) => ({
        id: prefix + i, language: 'en', skillId, type: 'choice', level,
        passage: 'Secret passage ' + prefix + i, prompt: 'Private prompt ' + i,
        options: ['Morning','Evening'], answer: 'A', explanation: 'Private explanation',
      }))) };
    service.commit(file, service.preview(file).token);
    return service.library().items.flatMap(q => q.origins.filter(o => o.provenance.label === prefix).map(o => o.id));
  };
  const submit = async (origins: string[], answers: string[], requestId: string) => {
    const opened = service.open({ origins, requestId, mode: 'practice' });
    await service.answer(opened.id, { answers, assistance: 'declared-solo', revision: 0 }, 'submit');
    return opened.id;
  };
  const next = async () => {
    const response = await request('next-practice');
    expect(response.status).toBe(200);
    return (await response.json()).plan;
  };
  return { ...fixture, service, add, submit, next };
}

it('prioritizes weak skills, hides solutions and checks the exact recommendation again on open', async () => {
  const { add, submit, next, request, service, db } = setup();
  try {
    const group = add(detail,'focus',7);
    add(detail,'harder',5,'B2');
    const other = add(second,'other',6);
    expect(await next()).toBeNull();
    await submit(group.slice(0,3),['B','A','B'],'weak');
    await submit(other.slice(0,1),['A'],'sample');
    const plan = await next();
    expect(plan).toMatchObject({ skillId: detail, reason: 'practice', level: 'B1', status: 'ready', available: 4 });
    expect(plan.items).toHaveLength(3);
    expect(JSON.stringify(plan)).not.toMatch(/Secret passage|Private|Morning|Evening/);
    expect(service.list()).toHaveLength(2);
    const origins = plan.items.map((item: {originId:string}) => item.originId);
    const open = { requestId: 'confirm', mode: 'practice', origins, practiceToken: plan.token };
    expect((await request('papers', open, 'other/en')).ok).toBe(false);
    expect((await request('papers', { ...open, origins: [...origins].reverse() })).status).toBe(400);
    service.open({ mode: 'practice', origins: [origins[0]], requestId: 'concurrent' });
    expect((await request('papers', open)).status).toBe(400);
    const fresh = await next();
    expect(fresh.available).toBe(3);
    const input = { ...open, practiceToken: fresh.token, origins: fresh.items.map((item: {originId:string}) => item.originId) };
    const a = await request('papers', input);
    expect(a.status).toBe(200);
    expect(await (await request('papers', input)).json()).toEqual(await a.json());
    expect((await next()).skillId).toBe(second);
    expect(service.list()).toHaveLength(4);
  } finally { db.close(); }
});

it('gates a retest by actual elapsed time, reports shortages and never silently changes difficulty', async () => {
  const { add, submit, next, request, db } = setup();
  try {
    const ids = add(detail,'original',6);
    const id = await submit(ids.slice(0,3),['A','A','B'],'good');
    const early = await next();
    expect(early).toMatchObject({ status: 'waiting', reason: 'retest', token: null });
    expect(early.items).toEqual([]);
    const yesterday = new Date(Date.now() - 86401000).toISOString();
    db.run('UPDATE assessment_papers SET opened_at=?,submitted_at=? WHERE id=?', [yesterday,yesterday,id]);
    const due = await next();
    expect(due.status).toBe('ready');
    expect((await request('papers', { mode: 'practice', requestId: 'manual', origins: [ids[3]] })).ok).toBe(true);
    add(detail,'different',6,'A2');
    expect(await next()).toMatchObject({ status: 'short', token: null, available: 2, level: 'B1', items: [] });
  } finally { db.close(); }
});

it('reopens a reproduced skill after a delayed miss until recovery without changing the independent sets', async () => {
  const { add, submit, next, service, db, repo } = setup();
  try {
    const items = add(detail,'delayed',9);
    const first = await submit(items.slice(0,3), ['B','A','A'], 'first');
    const fresh = await submit(items.slice(3,6), ['A','A','A'], 'fresh');
    const date = (id: string, offset: number) => {
      const at = new Date(Date.UTC(2026,0,offset)).toISOString();
      db.run('UPDATE assessment_papers SET opened_at=?,submitted_at=? WHERE id=?', [at,at,id]);
    };
    date(first,1);
    date(fresh,2);
    const history = () => repo.practiceHistory('tester','en',1);
    const original = history().groups[0]!;
    expect(original.stage?.state).toBe('reproduced');
    expect(await next()).toBeNull();
    const wrong = await submit(items.slice(0,1), ['B'], 'retry');
    date(wrong,3);
    const suggested = await next();
    expect(suggested).toMatchObject({ reason: 'recheck', skillId: detail, status: 'ready', available: 3 });
    expect(suggested.items.map((i: {originId:string}) => i.originId)).not.toContain(items[0]);
    expect(history().groups[0]?.stage).toEqual(original.stage);
    expect(history().groups[0]?.followUp).toMatchObject({ missed: 1, tested: 1, corrected: 0 });
    expect(repo.practiceHistory('tester','ja').groups).toEqual([]);
    expect(repo.practiceHistory('other','en').groups).toEqual([]);
    const recovery = await submit(items.slice(0,1), ['A'], 'recovery');
    date(recovery,4);
    expect(await next()).toMatchObject({ reason: 'transfer', status: 'ready', recent: { total: 0, correct: 0 } });
    expect(history().groups[0]?.followUp).toMatchObject({ missed: 1, tested: 1, corrected: 1, next: null });
    expect(() => service.open({ mode: 'practice', requestId: 'stale', practiceToken: suggested.token,
      origins: suggested.items.map((i: {originId:string}) => i.originId) })).toThrow('推荐已经变化');
    const version = service.read(first).items[0]!.versionId;
    db.run("UPDATE assessment_versions SET state='excluded' WHERE id=?", [version]);
    expect(history().groups[0]?.followUp?.missed).toBe(0);
    db.run("UPDATE assessment_versions SET state='approved' WHERE id=?", [version]);
    expect(history().groups[0]?.followUp?.corrected).toBe(1);
  } finally { db.close(); }
});

it('requires a delayed opening for transfer, then recommends new material until the group meets the target', async () => {
  const { add, submit, next, request, service, db, repo } = setup();
  try {
    const items = add(detail,'transfer',11);
    const shift = (id: string, days: number) => {
      const at = new Date(Date.now() - days * 86_400_000).toISOString();
      db.run('UPDATE assessment_papers SET opened_at=?,submitted_at=? WHERE id=?', [at,at,id]);
    };
    const initial = await submit(items.slice(0,1), ['B'], 'initial');
    shift(initial,6);
    const fixed = await submit(items.slice(0,1), ['A'], 'fixed');
    const inspect = () => repo.practiceHistory('tester','en',1).groups[0]!.transfer;
    const wait = await next();
    expect(wait).toMatchObject({ reason:'transfer', status:'waiting', items:[], token:null });
    expect(wait.eligibleAt).toBe(inspect()?.eligibleAt);
    shift(fixed,4);
    const old = await next();
    expect(old).toMatchObject({ status:'ready', available:10 });
    const open = (plan: typeof old, requestId: string) => service.open({
      requestId, mode:'practice', practiceToken:plan.token, origins:plan.items.map((item: { originId: string }) => item.originId),
    });
    shift(fixed,3);
    expect(() => open(old,'outdated')).toThrow('推荐已经变化');
    const check = open(await next(),'check');
    expect(check).not.toHaveProperty('review');
    await service.answer(check.id, { revision:0, answers:['B','B','A'], assistance:'declared-solo' }, 'submit');
    shift(check.id,2);
    expect(inspect()).toMatchObject({ state:'practice', recent:{ total:3, correct:1 }, example:{paperId:check.id, ordinal:0} });
    const focus = await next();
    expect(focus).toMatchObject({ reason:'transfer-practice', status:'ready', available:7, recent:{ total:3, correct:1 } });
    const final = open(focus,'final');
    await service.answer(final.id, { revision:0, answers:['A','A','A'], assistance:'declared-solo' }, 'submit');
    expect(inspect()).toMatchObject({ state:'met', recent:{ total:3, correct:3 } });
    expect(await next()).toMatchObject({ reason:'retest', status:'waiting' });
    expect((await request('papers', { mode:'practice', origins:[items[0]], requestId:'again' })).ok).toBe(true);
  } finally { db.close(); }
});

it('rejects archived text for transfer, including an archive saved while a paper is open', async () => {
  const { add, submit, next, service, db, repo } = setup();
  try {
    const items = add(detail,'archive',6);
    const first = await submit(items.slice(0,1), ['B'], 'wrong');
    const repeat = await submit(items.slice(0,1), ['A'], 'fixed');
    for (const [i,id] of [first,repeat].entries()) {
      const at = new Date(Date.now() - (5 - i * 2) * 86_400_000).toISOString();
      db.run('UPDATE assessment_papers SET opened_at=?,submitted_at=? WHERE id=?', [at,at,id]);
    }
    const save = (id: string) => service.archive({ label:id, rights:'original', category:'试读', url:null,
      text:' SECRET    passage ' + id.toUpperCase() });
    const plan = await next();
    expect(plan.available).toBe(5);
    save(plan.items[0].externalId);
    const refreshed = await next();
    expect(refreshed.available).toBe(4);
    const check = service.open({requestId:'three',mode:'practice',origins:refreshed.items.map((q: {originId:string}) => q.originId)});
    save(refreshed.items[1].externalId);
    await service.answer(check.id,{revision:0, answers:['A','A','B'], assistance:'declared-solo'},'submit');
    const history = () => repo.practiceHistory('tester','en').groups[0]!;
    expect(history().transfer).toMatchObject({state:'collect', recent:{total:2,correct:1}});
    expect(history().conditions?.soloNew.total).toBe(4);
    const before = history();
    await Bun.sleep(5);
    save(refreshed.items[2].externalId);
    expect(history()).toEqual(before);
    expect(await next()).toMatchObject({ status:'short', available:1, items:[], token:null });
  } finally { db.close(); }
});

it('links the optional daily practice to a verified paper, without changing the frozen plan or counting a draft', async () => {
  const { repo, db, add, submit, service, request } = setup();
  try {
    const original = await repo.getOrCreateDailyStudyPlan('tester', undefined, 'en');
    if (!original.ok) throw original.error;
    const today = async () => {
      const response = await request('today-practice');
      expect(response.status).toBe(200);
      return TodayPracticeSchema.parse(await response.json());
    };
    expect((await today()).result.state).toBe('none');
    const coach = new LearningPlanTool(repo);
    const advise = () => coach.execute({ action: 'next' }, { userId: 'tester', sessionId: 'coach' });
    const ids = add(detail,'local',10);
    await submit(ids.slice(0,3),['B','A','B'],'baseline');
    const { day, result } = await today();
    if (result.state !== 'suggested') throw new Error('expected practice');
    expect(result.plan).toMatchObject({ status: 'ready', reason: 'practice', recent: { correct: 1, total: 3 } });
    expect(await advise()).toMatchObject({ ok: true, value: { next: 'practice', daily: { status: 'ready', skillId: detail } } });
    expect(day).toBe(original.value.planDate);
    expect(JSON.stringify(result)).not.toMatch(/Private|Secret|Morning/);
    expect(service.list()).toHaveLength(1);
    const input = { requestId: 'daily', mode: 'practice', practiceDay: day, practiceToken: result.plan.token,
      origins: result.plan.items.map(q => q.originId) };
    expect((await request('papers', { ...input, practiceDay: '2001-01-01' })).status).toBe(400);
    expect((await request('papers', input, 'other/en')).status).toBe(400);
    expect((await request('papers', { ...input, practiceDay: undefined })).status).toBe(400);
    const opened = await request('papers', input);
    expect(opened.status).toBe(200);
    const { id } = await opened.json();
    expect(await (await request('papers', input)).json()).toMatchObject({ id });
    expect((await request('papers', { ...input, requestId: 'second' })).status).toBe(400);
    await service.answer(id, { revision: 0, answers: ['A','',''], assistance: 'unknown' }, 'draft');
    expect((await today()).result).toEqual({ state: 'resume', paperId: id });
    expect(await advise()).toMatchObject({ ok: true, value: { next: 'resume' } });
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    db.run('UPDATE assessment_papers SET opened_at=? WHERE id=?', [yesterday, id]);
    expect((await today()).result.state).toBe('resume');
    await service.answer(id, { revision: 1, answers: ['A','B','A'], assistance: 'assisted' }, 'submit');
    expect((await today()).result).toEqual({ state: 'submitted', paperId: id, assistance: 'assisted', correct: 2, total: 3 });
    expect(await advise()).toMatchObject({ ok: true, value: { next: 'review_result',
      daily: { assistance: 'assisted', correct: 2, total: 3 } } });
    const after = await repo.getOrCreateDailyStudyPlan('tester', undefined, 'en');
    if (!after.ok) throw after.error;
    expect(after.value.steps.map(s => s.id)).toEqual(original.value.steps.map(s => s.id));
    expect(after.value.completedCount).toBe(original.value.completedCount);
    db.run('UPDATE assessment_papers SET submitted_at=? WHERE id=?', [yesterday, id]);
    expect((await today()).result.state).toBe('suggested');
    expect(service.list()).toHaveLength(2);
  } finally { db.close(); }
});

it('does not derive a daily weakness from help, and shares the spacing and supply restrictions', async () => {
  const { repo, db, add, submit, service, request } = setup();
  try {
    await repo.getOrCreateDailyStudyPlan('tester', undefined, 'en');
    const ids = add(detail,'help',7);
    const paper = service.open({ mode: 'practice', origins: ids.slice(0,1), requestId: 'helped' });
    await service.answer(paper.id, { revision: 0, answers: ['B'], assistance: 'assisted' }, 'submit');
    const read = async () => TodayPracticeSchema.parse(await (await request('today-practice')).json()).result;
    expect((await read()).state).toBe('none');
    await submit(ids.slice(1,4),['A','A','A'],'solo');
    expect(await read()).toMatchObject({ state: 'suggested', plan: { status: 'waiting', items: [], token: null } });
    service.open({ mode: 'practice', origins: ids.slice(4,5), requestId: 'manual' });
    expect(await read()).toMatchObject({ state: 'suggested', plan: { status: 'short', available: 2, items: [], token: null } });
    expect(service.list()).toHaveLength(3);
  } finally { db.close(); }
});

it('shares report recommendations with today and never opens for an inactive language', async () => {
  const { repo, db, add, submit, request, next, service } = setup();
  try {
    await repo.getOrCreateDailyStudyPlan('tester', undefined, 'en');
    const ids = add(detail,'shared',9);
    await submit(ids.slice(0,3),['A','B','B'],'solo');
    const today = async () => TodayPracticeSchema.parse(await (await request('today-practice')).json());
    const { day, result } = await today();
    if (result.state !== 'suggested') throw new Error('missing daily suggestion');
    const origins = result.plan.items.map(i => i.originId);
    const input = { requestId: 'daily', mode: 'practice', practiceDay: day, practiceToken: result.plan.token, origins };
    const change = async (targetLanguage: 'ja' | 'en') => repo.updateLearnerProfile('tester', {
      targetLanguage, studyGoal: targetLanguage === 'ja' ? 'JLPT_N3' : 'IELTS', learnerLevel: 'INTERMEDIATE',
    });
    expect((await change('ja')).ok).toBe(true);
    expect((await request('papers',input)).status).toBe(400);
    expect((await request('today-practice', undefined, 'tester/ja')).ok).toBe(true);
    expect((await change('en')).ok).toBe(true);
    const fromReport = await next();
    const paper = service.open({ mode: 'practice', requestId: 'report', practiceToken: fromReport.token, origins });
    expect((await today()).result).toEqual({ state: 'resume', paperId: paper.id });
    expect((await request('papers',input)).status).toBe(400);
    await service.answer(paper.id,{ revision: 0, assistance: 'declared-solo', answers: ['A','B','B'] },'submit');
    const versionId = paper.items[0]!.versionId;
    service.change(paper.id,{ requestId: 'dispute', action: 'dispute', versionId, ordinal: 0 });
    expect((await today()).result).toMatchObject({ state: 'submitted', total: 2, correct: 0 });
    service.change(paper.id,{ requestId: 'restore', action: 'restore', versionId, ordinal: 0 });
    expect((await today()).result).toMatchObject({ state: 'submitted', total: 3, correct: 1 });
  } finally { db.close(); }
});

it('counts daily answers exactly once towards an existing quiz goal, never on preview, open or draft', async () => {
  const { repo, db, add, submit, service } = setup();
  try {
    const options = await repo.updateLearnerProfile('tester', {
      targetLanguage: 'en', dailyGoalQuizzes: 5, learnerLevel: 'ADVANCED', studyGoal: 'IELTS',
    });
    if (!options.ok) throw options.error;
    const readPlan = async () => {
      const plan = await repo.getOrCreateDailyStudyPlan('tester', undefined, 'en');
      if (!plan.ok) throw plan.error;
      return plan.value;
    };
    const activity = () => repo.getDailyTaskProgress('tester', undefined, 'en');
    const original = await readPlan();
    const ids = add(detail,'activity',6);
    await submit(ids.slice(0,3), ['A','B','B'], 'initial');
    const { result, day } = service.todayPractice();
    if (result.state !== 'suggested' || !result.plan.token) throw new Error('no suggestion');
    const paper = service.open({ requestId: 'credit', mode: 'practice', practiceDay: day,
      practiceToken: result.plan.token, origins: result.plan.items.map(q => q.originId) });
    await service.answer(paper.id, { answers: ['A','',''], revision: 0, assistance: 'declared-solo' }, 'draft');
    expect(await activity()).toMatchObject({ value: { quizzesCount: 3 } });
    const input = { answers: ['A','B','A'], revision: 1, assistance: 'declared-solo' as const };
    await service.answer(paper.id, input, 'submit');
    await service.answer(paper.id, input, 'submit');
    expect(await activity()).toMatchObject({ value: { quizzesCount: 6 } });
    const current = await readPlan();
    expect(current.steps.map(s => s.id)).toEqual(original.steps.map(s => s.id));
    expect(current.steps.find(s => s.id === 'step_quiz')).toMatchObject({ done: true });
  } finally { db.close(); }
});
