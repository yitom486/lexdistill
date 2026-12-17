import { readingChecks } from '../../../../../gateway/src/modules/learning-progress/assessment/reading-checks.js';
import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it("题库从正式侧栏进入，隔离草稿和语种，断线核对后按原题复盘", async () => {
  if (!process.env['LEXDISTILL_ASSESSMENT_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEXDISTILL_ASSESSMENT_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [exit, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ exit, output: exit ? output.slice(-4000) : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const h = await bootDomBackend(true);
  const has = (text: string) => h.doc.body.textContent?.includes(text) === true;
  const see = (text: string) => h.waitFor(() => has(text));
  try {
    expect(h.doc.querySelector('aside')?.textContent).toContain('题库与测验');
    await h.click('题库与测验');
    await see('开始阅读小测');
    await h.click('开始阅读小测');
    await see('整卷作答');
    const service = h.repo.assessment(h.userId, 'en');
    const paper = service.read(service.list()[0]!.id);
    const options = paper.items.map(item => {
      const content = readingChecks.find(check => check.externalId === item.externalId)?.content;
      if (content?.type !== 'choice') throw new Error('小测题型错误');
      return content.answer + '. ' + content.options[content.answer.charCodeAt(0) - 65];
    });
    expect(has('参考答案')).toBe(false);
    await h.click(options[0]!);
    await h.click('独立作答');
    await see('本机暂存中');
    await h.setTrack('ja');
    await see('导入题库');
    expect(has('整卷作答')).toBe(false);
    await h.setTrack('en');
    await see('已答 1 / 3 题');
    await h.click('保存草稿');
    await see('草稿已保存到学习库');
    await h.click('下一题');
    await h.click(options[1] === 'B. False' ? 'A. True' : 'B. False');
    await h.click('下一题');
    await h.click(options[2]!);
    h.failNextObjectivePost();
    await h.click('交卷并查看解析');
    await see('保存未确认');
    expect(has('参考答案')).toBe(false);
    await h.click('核对回执');
    await see('答对 2 / 3 题');
    for (let i = 1; i <= 3; i++) {
      expect(h.doc.querySelector('[aria-label="第 ' + i + ' 题"]')?.getAttribute('aria-description')).toBe(i === 2 ? '答错' : '答对');
    }
    await h.click('第 2 题');
    expect(has('参考答案 ' + options[1]![0])).toBe(true);
    expect(has('我的答案 ' + (options[1] === 'B. False' ? 'A' : 'B'))).toBe(true);
    expect(h.repo.assessment(h.userId, 'en').profile().first).toEqual({ correct: 2, total: 3 });
    await h.click('返回题库');
    await see('导入题库');
    await h.click('导入题库');
    await h.click('载入示例');
    await h.click('获授权');
    await h.click('预览文件');
    await see('可写入 1');
    await h.typeIn(h.doc.body, '来源名称', '课堂练习');
    expect(has('可写入 1')).toBe(false);
    await h.click('预览文件');
    await see('可写入 1');
    await h.click('确认导入');
    await see('已写入 1');
    await h.click('题库练习');
    await see('课堂练习');
    await h.click('选择 q1');
    await h.click('开始模拟考试');
    await see('The library opens');
    expect(has('参考答案')).toBe(false);
    await h.click('A. Friday');
    await h.click('交卷并查看解析');
    await see('答对 1 / 1 题');
    expect(has('参考答案 A')).toBe(true);
    await h.click('返回题库');
    await h.click('我的试卷');
    await see('模拟考试');
    await h.click('复盘模拟考试');
    await see('答对 1 / 1 题');
    await h.setTrack('ko');
    await see('导入题库');
    expect(has('课堂练习')).toBe(false);
    expect(h.gradeCalls()).toBe(0);
  } finally {
    await h.cleanup();
  }
}, 50000);
