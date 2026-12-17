import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it("多窗口草稿冲突需要核对，保留帮助标记，已交卷只能对照", async () => {
  if (!process.env['LEXDISTILL_ASSESSMENT_CONFLICT_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEXDISTILL_ASSESSMENT_CONFLICT_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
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
    await h.click('题库与测验');
    await see('开始阅读小测');
    await h.click('开始阅读小测');
    await see('整卷作答');
    const id = service.list()[0]!.id;
    await h.click('A. True');
    await h.click('独立作答');
    await h.click('保存草稿');
    await see('草稿已保存到学习库');
    await h.click('B. False');
    await h.click('下一题');
    await h.click('C. Not Given');
    await h.setTrack('ja');
    await see('导入题库');
    await service.answer(id, { revision: 1, assistance: 'assisted', answers: ['A','','C'] }, 'draft');
    await h.setTrack('en');
    await see('本机暂存和学习库有差异');
    const disabled = (name: string) => [...h.doc.querySelectorAll('button')].find(b => b.textContent === name)?.disabled;
    expect(disabled('保存草稿')).toBe(true);
    expect(disabled('交卷并查看解析')).toBe(true);
    expect(has('本机 B')).toBe(true);
    expect(has('学习库 A')).toBe(true);
    expect(has('会保留“用了帮助”')).toBe(true);
    expect(service.read(id).answers).toEqual(['A','','C']);
    await h.click('保留本机作答');
    await see('本机暂存中');
    expect(has('本机暂存和学习库有差异')).toBe(false);
    expect(disabled('独立作答')).toBe(true);
    expect(service.read(id).revision).toBe(2);
    await h.click('保存草稿');
    await see('草稿已保存到学习库');
    expect(service.read(id)).toMatchObject({ revision: 3, assistance: 'assisted', answers: ['B','C',''] });
    await h.click('第 3 题');
    await h.click('A. True');
    await service.answer(id, { revision: 3, assistance: 'assisted', answers: ['A','C','B'] }, 'draft');
    await h.click('保存草稿');
    await see('保存未确认');
    await h.click('核对回执');
    await see('本机暂存和学习库有差异');
    await h.click('采用学习库草稿');
    await see('草稿已保存到学习库');
    await h.click('C. Not Given');
    await service.answer(id, { revision: 4, assistance: 'assisted', answers: ['A','C','B'] }, 'submit');
    await h.click('交卷并查看解析');
    await see('保存未确认');
    await h.click('核对回执');
    await see('本机暂存与已交卷答案不同');
    expect(has('保留本机作答')).toBe(false);
    expect(has('本机 C')).toBe(true);
    await h.click('移除本机暂存');
    expect(has('本机暂存与已交卷答案不同')).toBe(false);
    expect(service.read(id).answers).toEqual(['A','C','B']);
    expect(service.profile().assisted.total).toBe(3);
    expect(service.profile().first.total).toBe(0);
  } finally {
    await h.cleanup();
  }
}, 50000);
