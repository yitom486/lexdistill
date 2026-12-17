import { fakeTextModel } from '../../../../../gateway/src/__tests__/assessment-model-fixture.js';
import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it("大纲查缺 → 手动补题 → 中断确认 → 审核 → 按覆盖组卷", async () => {
  if (!process.env['LEXDISTILL_SYLLABUS_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEXDISTILL_SYLLABUS_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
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
    await h.click('题库与测验');
    await see('大纲组卷');
    await h.click('大纲组卷');
    await see('检查大纲覆盖');
    await h.typeIn(h.doc.body, '大纲名称', '我的大纲');
    await h.typeIn(h.doc.body, '每题分值 1', '3');
    await h.click('允许复用旧材料');
    await h.click('题库练习');
    await h.click('大纲组卷');
    expect(h.doc.querySelector<HTMLInputElement>('input[aria-label="大纲名称"]')?.value).toBe('我的大纲');
    expect(h.doc.querySelector<HTMLInputElement>('input[aria-label="每题分值 1"]')?.value).toBe('3');
    await h.click('检查大纲覆盖');
    await see('缺 1 题');
    expect(mock.sent).toHaveLength(0);
    await h.click('准备 AI 补题');
    await see('Test');
    expect(has('英语 · 阅读细节')).toBe(true);
    expect(has('en.reading.detail')).toBe(true);
    await h.waitFor(() => Boolean(h.doc.querySelector('button[aria-label="确认生成 1 题"]:not(:disabled)')));
    expect(mock.sent).toHaveLength(0);
    mock.control.wait = true;
    await h.click('确认生成 1 题');
    await h.waitFor(() => mock.sent.length > 0);
    await h.click('停止生成');
    await see('已取消');
    expect(Array.from(h.doc.querySelectorAll('[role="status"]')).some(v => v.textContent?.includes('已取消'))).toBe(true);
    expect(mock.events).toEqual(['stop','close']);
    mock.control.wait = false;
    mock.control.output = JSON.stringify({ questions: [{
      content: { type: 'choice', skillId: 'en.reading.detail', passage: 'Mika ran on Friday.',
        prompt: 'When did Mika run?', options: ['Thursday', 'Friday'], answer: 'B', level: null, explanation: 'On Friday 即星期五。' },
      evidence: { kind: 'quote', quote: 'on Friday' },
    }] });
    await h.click('确认生成 1 题');
    await see('待审核 1 题');
    expect(mock.sent).toHaveLength(2);
    expect(mock.sent[1]).not.toContain('我的大纲');
    expect(has('When did Mika run?')).toBe(true);
    expect(has('原文依据')).toBe(true);
    await h.click('填空');
    await h.click('检查大纲覆盖');
    await see('缺 1 题');
    expect(has('请先审核下方题目')).toBe(false);
    expect(has('准备 AI 补题')).toBe(true);
    await h.click('单选');
    await h.click('检查大纲覆盖');
    await see('请先审核下方题目');
    expect(has('准备 AI 补题')).toBe(false);
    await h.click('确认可用');
    await see('已覆盖 1 / 1 题');
    const source = h.repo.assessment(h.userId, 'en').library().items[0]!.origins[0]!;
    expect(has('AI 题 ' + source.id.slice(0, 8))).toBe(true);
    expect(has(source.externalId)).toBe(false);
    expect(has('When did Mika run?')).toBe(false);
    await h.click('按大纲开卷');
    await see('When did Mika run?');
    expect(has('参考答案')).toBe(false);
    expect(has('我的大纲')).toBe(true);
    await h.click('B. Friday');
    await h.click('交卷并查看解析');
    await see('得分 3 / 3');
    expect(has('原文依据')).toBe(true);
    expect(mock.sent).toHaveLength(2);
    await h.click('返回题库');
    await h.click('题库练习');
    await see('AI 题 ' + source.id.slice(0, 8));
    expect(has(source.externalId)).toBe(false);
    await h.typeIn(h.doc.body, '按考点、来源、难度或题号筛选', '阅读细节');
    expect(has('AI 题 ' + source.id.slice(0, 8))).toBe(true);
  } finally {
    await h.cleanup();
  }
}, 50000);
