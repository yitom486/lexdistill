import { expect, it } from 'bun:test';
import { assessmentFixture } from './assessment-fixture.js';

for (const [language, format, skillId, answers] of [
  ['en', 'csv', 'en.reading.detail', ['A', 'In the shed']],
  ['ja', 'json', 'jp.reading.detail', ['B', '図書館で']],
  ['ko', 'csv', 'ko.reading.detail', ['C', '두 개']],
] as const) {
  it('imports the published ' + language + ' example and scores both item types in a frozen exam', async () => {
    const { db, repo } = assessmentFixture();
    try {
      const service = repo.assessment('reader', language);
      const text = await Bun.file(new URL('../../../../docs/user-guide/examples/' + language + '.' + format, import.meta.url)).text();
      const file = { text, label: 'LexDistill 示例', url: null, rights: 'authorized' as const, format };
      const preview = service.preview(file);
      expect(preview).toMatchObject({ invalid: 0, changes: 2 });
      expect(service.commit(file, preview.token)).toMatchObject({ created: 2, skipped: 0 });
      expect(service.commit(file, preview.token)).toMatchObject({ created: 0, skipped: 2 });
      const syllabus = {
        title: '阅读练习', version: '1', source: '练习示例', language, materials: 'unopened' as const,
        rows: (['choice', 'fill'] as const).map((type, i) => ({ type, count: 1, skillId, level: null, points: i + 1 })),
      };
      const coverage = service.coverage(syllabus);
      expect(coverage).toMatchObject({ missing: 0, total: 2, totalPoints: 3 });
      const paper = service.open({ mode: 'exam', requestId: 'example', syllabus, coverageToken: coverage.token });
      expect(paper).not.toHaveProperty('review');
      const submitted = await service.answer(paper.id, { revision: 0, answers: [...answers], assistance: 'unknown' }, 'submit');
      expect(submitted).toMatchObject({ status: 'submitted', score: { earned: 3, possible: 3 } });
      expect(service.coverage(syllabus).missing).toBe(2);
      const history = repo.practiceHistory('reader', language);
      expect(history.observations).toBe(2);
      expect(history.groups).toHaveLength(2);
      expect(history.groups.map(g => g.task?.type).sort()).toEqual(['choice','fill']);
      for (const group of history.groups) {
        expect(group.task?.kind).toBe('file');
        expect(group.conditions?.unknown).toEqual({ total: 1, correct: 1 });
        expect(group.conditions?.soloNew.total).toBe(0);
      }
      if (language === 'en') expect(service.profile().first.total).toBe(0);
    } finally { db.close(); }
  });
}

it('keeps type, level, provenance and assistance distinct, including a new question on an old passage', async () => {
  const { db, repo } = assessmentFixture();
  try {
    const service = repo.assessment('reader', 'en');
    const one = { id: 'a', language: 'en', skillId: 'en.reading.detail', type: 'choice', level: 'B1',
      passage: 'Mira meets Theo at two.', prompt: 'When?', options: ['At two','At six'], answer: 'A', explanation: 'private-key' };
    const rows = [one, { ...one, id: 'b', prompt: 'Who does Mira meet?', options: ['Theo','Alex'] },
      { ...one, id: 'c', level: 'B2', passage: 'The show begins at two.' },
      { ...one, id: 'd', passage: 'The clocks stopped at two.' }];
    const file = { label: 'private-source', rights: 'original' as const, url: null, format: 'json' as const, text: JSON.stringify(rows) };
    service.commit(file, service.preview(file).token);
    const origins = service.library().items.flatMap(q => q.origins);
    for (const [i, [id, assistance, answer]] of ([
      ['a','declared-solo','A'], ['b','declared-solo','B'], ['a','assisted','A'], ['c','declared-solo','B'],
      ['d','unknown','A'],
    ] as const).entries()) {
      const origin = origins.find(v => v.externalId === id)!;
      const paper = service.open({ requestId: 'run' + i, mode: 'practice', origins: [origin.id] });
      await service.answer(paper.id, { answers: [answer], assistance, revision: 0 }, 'submit');
    }
    const history = repo.practiceHistory('reader', 'en', 1, 2);
    expect(history.observations).toBe(5);
    expect(history.entries).toHaveLength(1);
    expect(history.groups).toHaveLength(2);
    expect(history.groups.find(g => g.task?.level === 'B1')).toMatchObject({
      task: { kind: 'file', type: 'choice', level: 'B1' },
      conditions: { soloNew: { total: 1, correct: 1 }, soloKnown: { total: 1, correct: 0 },
        assisted: { total: 1, correct: 1 }, unknown: { total: 1, correct: 1 } },
    });
    expect(history.groups.find(g => g.task?.level === 'B2')?.conditions?.soloNew).toEqual({ total: 1, correct: 0 });
    expect(JSON.stringify(history)).not.toMatch(/Mira|Theo|private-|When\?|At two/);
    expect(service.profile().first.total).toBe(0);
    expect(repo.practiceHistory('reader', 'ko').observations).toBe(0);
  } finally { db.close(); }
});

it('keeps delayed retries separate from self-ratings and new evidence across all three languages', async () => {
  const { db, repo } = assessmentFixture();
  try {
    for (const [language, format, goal, correct] of [
      ['en','csv','IELTS','A'], ['ja','json','JLPT_N3','B'], ['ko','csv','TOPIK_I','C'],
    ] as const) {
      const profile = await repo.updateLearnerProfile('reader', {
        targetLanguage: language, studyGoal: goal, learnerLevel: 'ADVANCED',
      });
      expect(profile.ok).toBe(true);
      const service = repo.assessment('reader', language);
      const text = await Bun.file(new URL('../../../../docs/user-guide/examples/' + language + '.' + format, import.meta.url)).text();
      const file = { text, label: '延期验证', url: null, rights: 'authorized' as const, format };
      service.commit(file, service.preview(file).token);
      const origins = service.library().items.filter(q => q.type === 'choice').map(q => q.origins[0]!.id);
      const history = () => repo.practiceHistory('reader', language);
      const wrong = correct === 'A' ? 'B' : 'A';
      for (const [i,answer] of [wrong, wrong, correct].entries()) {
        const paper = service.open({ requestId: language + i, mode: 'practice', origins });
        await service.answer(paper.id, { revision: 0, answers: [answer], assistance: 'declared-solo' }, 'submit');
        const time = new Date(Date.UTC(2026,0,i + 1)).toISOString();
        db.run('UPDATE assessment_papers SET opened_at=?,submitted_at=? WHERE id=?', [time,time,paper.id]);
        expect(history().groups[0]).toMatchObject({
          stage: { state: 'collect', recent: { total: 1, correct: 0 } },
          followUp: { missed: 1, tested: i === 0 ? 0 : 1, corrected: i === 2 ? 1 : 0 },
        });
      }
      const topic = history().groups[0]!;
      expect(topic.transfer).toMatchObject({ state: 'collect', recent: { total: 0 } });
      const passages = {
        en: ['The gallery opens at nine.', 'The bus leaves at noon.', 'The class starts at ten.'],
        ja: ['美術館は九時に開きます。', 'バスは正午に出発します。', '授業は十時に始まります。'],
        ko: ['미술관은 아홉 시에 열어요.', '버스는 정오에 출발해요.', '수업은 열 시에 시작해요.'],
      };
      const material = { ...file, label:'新材料', format:'json' as const,
        text:JSON.stringify(passages[language].map((passage, i) => ({
          id:'new-' + i, language, skillId:topic.skillId, level:topic.task!.level, type:'choice',
          passage, prompt:'文中提到的时间是几点？', options:['09:00','12:00','10:00'], answer:['A','B','C'][i],
          explanation:'时间是' + ['九点','正午','十点'][i],
        }))) };
      service.commit(material, service.preview(material).token);
      const selected = service.library().items.flatMap(q => q.origins.filter(o => o.provenance.label === material.label))
        .sort((a,b) => a.externalId.localeCompare(b.externalId)).map(o => o.id);
      const transfer = service.open({requestId:'transfer-' + language,mode:'practice',origins:selected});
      await service.answer(transfer.id,{revision:0,answers:['A','A','C'],assistance:'declared-solo'},'submit');
      expect(history().groups[0]?.transfer).toMatchObject({state:'met',recent:{total:3,correct:2},
        example:{paperId:transfer.id, ordinal:1}});
      expect(await repo.getLearnerProfile('reader', language)).toMatchObject({ ok: true, value: { learnerLevel: 'ADVANCED' } });
      const before = history();
      expect((await repo.updateLearnerProfile('reader', { learnerLevel: 'BEGINNER' })).ok).toBe(true);
      expect(history()).toEqual(before);
    }
  } finally { db.close(); }
});
