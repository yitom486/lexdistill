import { expect, it, mock } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it('今日学习从独立证据预览一组，开卷后跨页续答，交卷后只显示有效题目成绩', async () => {
  if (!process.env['LEXDISTILL_TODAY_PRACTICE_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', import.meta.path], {
      env: { ...process.env, LEXDISTILL_TODAY_PRACTICE_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [exit, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ exit, output: exit ? output.slice(-4000) : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  mock.module('../../magicui/NumberTicker.js', () => ({ NumberTicker: ({ value }: { value: number }) => <span>{value}</span> }));
  const h = await bootDomBackend(true, undefined, true);
  const has = (text: string) => h.doc.body.textContent?.includes(text) === true;
  const see = (text: string) => h.waitFor(() => has(text));
  try {
    await h.click('题库与测验');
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
    await h.click('回到今日学习');
    await see('今日加练');
    await see('交卷计入今日做题量');
    await see('新材料最近答对 1/3');
    expect(has('When does this ship leave?')).toBe(false);
    expect(service.list()).toHaveLength(1);
    await h.click('查看加练题源');
    await see('港口练习');
    await h.click('确认练习 3 题');
    await see('When does this ship leave?');
    expect(service.list()).toHaveLength(2);
    await h.click('独立作答');
    await h.click('A. Seven');
    await h.click('保存草稿');
    await see('草稿已保存到学习库');
    await h.click('回到今日学习');
    await see('继续加练');
    expect(has('加练已交卷')).toBe(false);
    await h.click('继续加练');
    await see('When does this ship leave?');
    await h.click('第 2 题');
    await h.click('B. Nine');
    await h.click('第 3 题');
    await h.click('A. Seven');
    await h.click('交卷并查看解析');
    await see('at seven 表示七点。');
    await h.click('回到今日学习');
    await see('加练已交卷');
    await see('有效题目答对 2/3');
    expect(has('确认练习 3 题')).toBe(false);
    await h.click('查看加练复盘');
    await see('at seven 表示七点。');
    expect(service.list()).toHaveLength(2);
  } finally { await h.cleanup(); }
}, 50000);
