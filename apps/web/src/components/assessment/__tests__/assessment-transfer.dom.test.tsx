import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it('换材料验证区分重做和新题，提供原卷定位并隔离语种', async () => {
  if (!process.env['LEXDISTILL_TRANSFER_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', import.meta.path], {
      env: { ...process.env, LEXDISTILL_TRANSFER_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [exit, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ exit, output: exit ? output.slice(-4000) : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const h = await bootDomBackend(true);
  const has = (text: string) => h.doc.body.textContent?.includes(text) === true;
  const see = (text: string) => h.waitFor(() => has(text));
  try {
    const service = h.repo.assessment(h.userId, 'en');
    const file = { format: 'json' as const, label: '港口练习', url: null, rights: 'original' as const,
      text: JSON.stringify(Array.from({ length: 8 }, (_,i) => ({
        id: 'p' + i, language: 'en', type: 'choice', skillId: 'en.reading.detail',
        passage: 'The ship at gate ' + i + ' leaves at seven.', prompt: 'When does this ship leave?',
        options: ['Seven','Nine'], answer: 'A', explanation: 'at seven 表示七点。',
      }))) };
    service.commit(file, service.preview(file).token);
    const ids = service.library().items.map(q => q.origins[0]!.id);
    const db = h.repo.getRawDb();
    const answer = async (day: number, origins: string[], answers: string[]) => {
      const paper = service.open({ requestId: 'check' + day, mode: 'practice', origins });
      await service.answer(paper.id, { revision: 0, answers, assistance: 'declared-solo' }, 'submit');
      const at = new Date(Date.UTC(2026,0,day)).toISOString();
      db.run('UPDATE assessment_papers SET opened_at=?, submitted_at=? WHERE id=?', [at,at,paper.id]);
      return paper;
    };
    await answer(1,ids.slice(0,1),['B']);
    await answer(2,ids.slice(0,1),['A']);
    const sample = await answer(3,ids.slice(1,4),['A','B','B']);
    await h.click('我的学情');
    await see('分项进度');
    await h.click('分项进度');
    await see('独立新材料 4 题');
    expect(has('换材料验证')).toBe(true);
    expect(has('重做后首次开卷的材料答对 1/3')).toBe(true);
    expect(has('查看重做依据')).toBe(true);
    await h.click('推荐下一组');
    await see('港口练习');
    expect(has('换材料后仍需巩固')).toBe(true);
    expect(has('When does this ship leave?')).toBe(false);
    await h.click('查看换材料错题');
    await see('参考答案');
    expect(has(sample.items[1]!.passage!)).toBe(true);
    expect(service.list()).toHaveLength(3);
    await h.click('我的学情');
    await h.setTrack('ja');
    await see('分项进度');
    await h.click('分项进度');
    await see('还没有题库作答');
    expect(has('查看重做依据')).toBe(false);
  } finally { await h.cleanup(); }
}, 50000);
