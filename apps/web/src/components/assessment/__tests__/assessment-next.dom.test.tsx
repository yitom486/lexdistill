import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it('分项进度的推荐只展示题源，确认后才开卷并计入练习', async () => {
  if (!process.env['LEXDISTILL_NEXT_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', import.meta.path], {
      env: { ...process.env, LEXDISTILL_NEXT_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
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
      text: JSON.stringify(Array.from({ length: 6 }, (_,i) => ({
        id: 'p' + i, language: 'en', type: 'choice', skillId: 'en.reading.detail',
        passage: 'The ship at gate ' + i + ' leaves at seven.', prompt: 'When does this ship leave?',
        options: ['Seven','Nine'], answer: 'A', explanation: 'at seven 表示七点。',
      }))) };
    service.commit(file, service.preview(file).token);
    const origins = service.library().items.slice(0,3).map(q => q.origins[0]!.id);
    const first = service.open({ requestId: 'base', mode: 'practice', origins });
    await service.answer(first.id, { revision: 0, answers: ['A','B','B'], assistance: 'declared-solo' }, 'submit');
    const retry = service.open({ requestId: 'repeat', mode: 'practice', origins: [origins[1]!] });
    await service.answer(retry.id, { revision: 0, answers: ['B'], assistance: 'declared-solo' }, 'submit');
    const db = h.repo.getRawDb();
    for (const [day, id] of [first.id, retry.id].entries()) {
      const at = new Date(Date.UTC(2026,0,day + 1)).toISOString();
      db.run('UPDATE assessment_papers SET opened_at=?, submitted_at=? WHERE id=?', [at, at, id]);
    }
    await h.click('我的学情');
    await see('分项进度');
    await h.click('分项进度');
    await see('需要巩固');
    expect(has('首答错题 2 道')).toBe(true);
    expect(has('跨日独立重做 1 道')).toBe(true);
    expect(has('仍错 1 道')).toBe(true);
    expect(has('重练原题')).toBe(true);
    await h.click('推荐下一组');
    await see('港口练习');
    expect(has('隔日仍答错，换材料巩固')).toBe(true);
    expect(h.doc.querySelector('section[aria-label="下一组练习"]')?.textContent).toContain('新材料最近答对 1/3');
    expect(has('When does this ship leave?')).toBe(false);
    expect(service.list()).toHaveLength(2);
    await h.click('确认练习 3 题');
    await see('When does this ship leave?');
    expect(has('at seven 表示七点。')).toBe(false);
    expect(service.list()).toHaveLength(3);
    expect(service.list().filter(p => !p.submittedAt)).toHaveLength(1);
    await h.click('我的学情');
    await see('分项进度');
    await h.click('分项进度');
    await see('重练原题');
    await h.click('重练原题');
    await see('When does this ship leave?');
    expect(has('at seven 表示七点。')).toBe(false);
    const single = service.list().filter(p => !p.submittedAt && p.count === 1);
    expect(single).toHaveLength(1);
    expect(service.read(single[0]!.id).items[0]!.versionId).toBe(first.items[2]!.versionId);
  } finally {
    await h.cleanup();
  }
}, 50000);
