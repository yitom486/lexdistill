import { act } from '../../toc/__tests__/dom-setup.js';
import { fakeTextModel } from '../../../../../gateway/src/__tests__/assessment-model-fixture.js';
import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it('多段预览剔除未选内容，移除后重审，只派发一次，每题独立审核', async () => {
  if (!process.env['LEXDISTILL_BATCH_DOM']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', import.meta.path], {
      env: { ...process.env, LEXDISTILL_BATCH_DOM: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [exit, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ exit, output: exit ? output.slice(-4000) : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const mock = fakeTextModel();
  const h = await bootDomBackend(true, mock.adapter);
  const has = (text: string) => h.doc.body.textContent?.includes(text) === true;
  const see = (text: string) => h.waitFor(() => has(text));
  const one = 'Mika ran on Friday.';
  const two = 'The bus leaves at noon.';
  const full = one + '\nPrivate reminder!\n' + two;
  try {
    await h.click('题库与测验');
    await see('导入题库');
    await h.click('导入题库');
    await h.click('阅读原文');
    await h.typeIn(h.doc.body, '阅读原文', full);
    await h.typeIn(h.doc.body, '来源名称', '隐私来源');
    await h.click('本人原创');
    const field = h.doc.querySelector<HTMLTextAreaElement>('textarea[aria-label="阅读原文"]')!;
    const add = async (text: string) => {
      await act(async () => {
        field.focus();
        field.setSelectionRange(full.indexOf(text), full.indexOf(text) + text.length);
        h.doc.dispatchEvent(new Event('selectionchange', { bubbles: true }));
      });
      await see('加入选段');
      await h.click('加入选段');
    };
    await add(one);
    await add(two);
    await h.click('预览 2 个选段');
    await see('确认分析并生成 2 题');
    await h.click('移除选段 2');
    expect(has('确认分析并生成 2 题')).toBe(false);
    expect(mock.sent).toHaveLength(0);
    await add(two);
    await h.click('预览 2 个选段');
    await h.waitFor(() => !!h.doc.querySelector('button[aria-label="确认分析并生成 2 题"]:not(:disabled)'));
    mock.control.output = JSON.stringify({ questions: [
      { prompt: 'When did Mika run?', options: ['Friday','Sunday'], quote: 'on Friday' },
      { prompt: 'When does the bus leave?', options: ['Noon','Midnight'], quote: 'at noon' },
    ].map(({ quote, ...q }) => ({
      content: { ...q, passage: null, type: 'choice', answer: 'A', skillId: 'en.reading.detail', level: null, explanation: quote },
      evidence: { kind: 'quote', quote },
    })) });
    await h.click('确认分析并生成 2 题');
    await see('待审核 2 题');
    expect(mock.sent).toHaveLength(1);
    expect(mock.sent[0]).toContain(one);
    expect(mock.sent[0]).toContain(two);
    expect(mock.sent[0]).not.toMatch(/隐私来源|Private reminder/);
    expect(field.value).toBe(full);
    await h.click('题库练习');
    await see('2 题等待审核');
    await h.click('继续审核');
    await see('独立盲答');
    await h.click('独立盲答');
    await see('确认发送并盲答');
    expect(mock.sent).toHaveLength(1);
    await h.waitFor(() => !!h.doc.querySelector('button[aria-label="确认发送并盲答"]:not(:disabled)'));
    mock.control.output = JSON.stringify({ issue: 'none', answer: 'B' });
    await h.click('确认发送并盲答');
    await see('盲答选 B，与参考答案 A 不一致');
    expect(mock.sent).toHaveLength(2);
    expect(Object.keys(JSON.parse(mock.sent[1]!)).sort()).toEqual(['language','options','passage','prompt']);
    await h.click('返回题库练习');
    await see('继续审核');
    await h.click('继续审核');
    await see('盲答选 B，与参考答案 A 不一致');
    expect(mock.sent).toHaveLength(2);
    const blocked = [...h.doc.querySelectorAll('article')].find(el => el.textContent?.includes('盲答选 B'));
    expect([...blocked!.querySelectorAll('button')].find(el => el.textContent === '确认可用')?.disabled).toBe(true);
    await h.click('弃用此题');
    await see('待审核 1 题');
    await see('已弃用此题');
    await h.click('独立盲答');
    await h.waitFor(() => !!h.doc.querySelector('button[aria-label="确认发送并盲答"]:not(:disabled)'));
    mock.control.output = JSON.stringify({ issue: 'none', answer: 'A' });
    await h.click('确认发送并盲答');
    await see('盲答选 A，与参考答案一致');
    await h.click('确认可用');
    await see('已收录');
    await see('当前没有待审题目');
    await h.click('返回题库练习');
    await see('开始练习');
    expect(has('继续审核')).toBe(false);
    expect(h.repo.assessment(h.userId,'en').library().items.map(q => q.state).sort()).toEqual(['approved','excluded']);
  } finally { await h.cleanup(); }
}, 50000);
