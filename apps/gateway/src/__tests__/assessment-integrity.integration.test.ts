import { expect, it } from 'bun:test';
import { assessmentFixture } from './assessment-fixture.js';

const input = { revision: 0, answers: ['A', 'B', 'C'], assistance: 'declared-solo' };

for (const [reason, corrupt] of [
  ['a missing final item', "DELETE FROM assessment_paper_items WHERE ordinal=2"],
  ['a missing complete set', 'DELETE FROM assessment_paper_items'],
  ['a broken provenance key', "UPDATE assessment_origins SET external_id='changed-'||external_id"],
  ['a rewritten result', "UPDATE assessment_papers SET submission_json=json_set(submission_json,'$.results[0]',json(CASE json_extract(submission_json,'$.results[0]') WHEN 1 THEN 'false' ELSE 'true' END))"],
  ['a revision mismatch', 'UPDATE assessment_papers SET revision=revision+1'],
  ['an unsupported scorer', "UPDATE assessment_papers SET scorer='future'"],
  ['an impossible choice', "UPDATE assessment_papers SET submission_json=json_set(submission_json,'$.answers[1]','X')"],
  ['a pending item', "UPDATE assessment_versions SET state='pending'"],
  ['an inconsistent request', "UPDATE assessment_papers SET request_json=json_set(request_json,'$.mode','exam')"],
] as const) {
  it('prevents ' + reason + ' from contributing to review, history or a coach snapshot', async () => {
    const { db, paper, request, repo } = assessmentFixture();
    try {
      const p = await paper('papers', { mode: 'check', requestId: 'case' });
      await paper('papers/' + p.id + '/submit', input);
      db.run(corrupt);
      for (const name of ['profile', 'papers/' + p.id, 'coach-preview']) {
        const response = await request(name, name === 'coach-preview' ? { paperId: p.id } : undefined);
        expect(response.status).toBe(500);
        expect((await response.json()).error.code).toBe('E_ASSESSMENT_CORRUPT');
      }
      expect(() => repo.practiceHistory('tester', 'en')).toThrow();
      expect((await request('profile', undefined, 'other/en')).ok).toBe(true);
      expect(db.query('SELECT count(*) AS n FROM assessment_papers').get()).toEqual({ n: 1 });
    } finally { db.close(); }
  });
}

it('does not overwrite a damaged draft or update daily counts', async () => {
  const { db, paper, request } = assessmentFixture();
  try {
    const p = await paper('papers', { mode: 'check', requestId: 'draft' });
    const path = 'papers/' + p.id;
    await paper(path + '/draft', input);
    db.run("UPDATE assessment_papers SET draft_json=json_set(draft_json,'$.answers[1]','X')");
    const damaged = db.query('SELECT * FROM assessment_papers').get();
    expect((await request('profile')).ok).toBe(false);
    for (const action of ['draft','submit']) {
      expect((await request(path + '/' + action, { ...input, revision: 1 })).status).toBe(500);
    }
    expect(db.query('SELECT * FROM assessment_papers').get()).toEqual(damaged);
    expect(db.query('SELECT count(*) AS n FROM study_activity_logs').get()).toEqual({ n: 0 });
  } finally { db.close(); }
});
