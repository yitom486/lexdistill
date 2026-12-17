import { fakeTextModel } from '../../../../../gateway/src/__tests__/assessment-model-fixture.js';
import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it('定向练习先预览可撤销，单次发送与预览一致，切换语种中断，生成后待审', async () => {
  if (!process.env['LEXDISTILL_FOCUS_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', import.meta.path], {
      env: { ...process.env, LEXDISTILL_FOCUS_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [exit, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ exit, output: exit ? output.slice(-4000) : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const mock = fakeTextModel();
  const h = await bootDomBackend(true, mock.adapter);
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
    await answer(3,ids.slice(1,4),['A','B','B']);
    await h.click('我的学情');
    await see('分项进度');
    await h.click('分项进度');
    await see('独立新材料 4 题');
    const preview = async () => {
      await h.click('预览定向练习');
      await see('本次发送的分项摘要');
      await h.click('查看原始字段');
      return h.doc.querySelector('pre[aria-label="定向练习数据"]')?.textContent;
    };
    const data = await preview();
    expect(data).toContain('transfer');
    expect(data).not.toContain('港口');
    expect(data).not.toContain(h.userId);
    await h.click('关闭预览');
    await see('预览定向练习');
    expect(mock.creates.length).toBe(0);
    const run = async () => {
      await preview();
      await h.waitFor(() => !!h.doc.querySelector('button[aria-label="仅本次发送并生成一题"]:not(:disabled)'));
      await h.click('仅本次发送并生成一题');
    };
    mock.control.wait = true;
    await run();
    await h.waitFor(() => mock.sent.length === 1);
    await h.setTrack('ja');
    await h.waitFor(() => mock.events.includes('close'));
    expect(mock.events).toEqual(['stop','close']);
    expect(has('本次发送的分项摘要')).toBe(false);
    await h.setTrack('en');
    await see('分项进度');
    await h.click('分项进度');
    await see('预览定向练习');
    mock.control.wait = false;
    mock.control.output = JSON.stringify({
      guidance: { basis: 'transfer', method: '先找表示时间的词。', next: '用新时刻表核对出发时间。' },
      questions: [{ content: { type: 'choice', skillId: 'en.reading.detail', level: null,
        passage: 'The last train leaves at noon.', prompt: 'When is the final departure?',
        options: ['At noon','Midnight'], answer: 'A', explanation: 'at noon 表示中午。' },
        evidence: { kind: 'quote', quote: 'at noon' } }],
    });
    await run();
    await see('用新时刻表核对出发时间。');
    expect(has('换材料答对 1/3')).toBe(true);
    expect(has('仅本次发送并生成一题')).toBe(false);
    expect(mock.sent.map(value => JSON.parse(value))).toEqual([JSON.parse(data!), JSON.parse(data!)]);
    await h.click('去题库审核');
    await see('1 题等待审核');
    await h.click('继续审核');
    await see('When is the final departure?');
    expect(service.pending().items).toHaveLength(1);
    expect(mock.events).toEqual(['stop','close','close']);
  } finally { await h.cleanup(); }
}, 50000);
