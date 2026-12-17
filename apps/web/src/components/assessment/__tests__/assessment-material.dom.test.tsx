import { act } from '../../toc/__tests__/dom-setup.js';
import { fakeTextModel } from '../../../../../gateway/src/__tests__/assessment-model-fixture.js';
import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it('网络预览与模型授权分离，修改重审，保留来源，审核后练习', async () => {
  if (!process.env['LEXDISTILL_MATERIAL_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', import.meta.path], {
      env: { ...process.env, LEXDISTILL_MATERIAL_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [exit, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ exit, output: exit ? output.slice(-4000) : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const mock = fakeTextModel();
  const h = await bootDomBackend(true, mock.adapter);
  const has = (text: string) => h.doc.body.textContent?.includes(text) === true;
  const see = (text: string) => h.waitFor(() => has(text));
  const original = globalThis.fetch;
  const url = 'https://study.example/week1';
  const text = 'Mika ran on Friday. Tom ran on Tuesday.';
  let reads = 0;
  try {
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/import/source')) {
        reads++;
        const source = JSON.parse(String(init?.body));
        expect(source).toEqual({ format: 'text', url });
        return Response.json({ ...source, text });
      }
      return original(input, init);
    }, { preconnect: original.preconnect });
    await h.click('题库与测验');
    await see('导入题库');
    await h.click('导入题库');
    await h.click('阅读原文');
    await h.typeIn(h.doc.body, '出处网址', url);
    expect(reads).toBe(0);
    await h.click('读取网址');
    await see('已载入');
    expect(reads).toBe(1);
    await h.click('获授权');
    await h.click('预览发送内容');
    await see('确认分析并生成 1 题');
    await h.typeIn(h.doc.body, '来源名称', '私人读本');
    await h.typeIn(h.doc.body, '原文分类', '周末阅读');
    await h.click('保存到原文库');
    await see('已保存第 1 版');
    expect(mock.sent).toHaveLength(0);
    await h.typeIn(h.doc.body, '阅读原文', 'The new text mentions Sunday only.');
    expect(has('已保存第 1 版')).toBe(false);
    await h.click('保存到原文库');
    await see('已保存第 2 版');
    await h.click('清空本次输入');
    await h.click('题库练习');
    await h.click('导入题库');
    await h.click('阅读原文');
    await see('周末阅读');
    await h.typeIn(h.doc.body, '搜索原文库', '无匹配');
    await see('没有匹配的原文');
    await h.typeIn(h.doc.body, '搜索原文库', '周末阅读');
    await h.click('载入 私人读本 第 1 版');
    await see('已载入第 1 版');
    expect(h.doc.querySelector<HTMLTextAreaElement>('textarea[aria-label="阅读原文"]')?.value).toBe(text);
    expect(reads).toBe(1);
    expect(mock.sent).toHaveLength(0);
    expect(has('确认分析并生成 1 题')).toBe(false);
    const field = h.doc.querySelector<HTMLTextAreaElement>('textarea[aria-label="阅读原文"]')!;
    const excerpt = text.split(' Tom')[0]!;
    await act(async () => {
      field.focus();
      field.setSelectionRange(0, excerpt.length);
      h.doc.dispatchEvent(new Event('selectionchange', { bubbles: true }));
    });
    await see('预览选中段落');
    await h.click('预览选中段落');
    await h.waitFor(() => Boolean(h.doc.querySelector('button[aria-label="确认分析并生成 1 题"]:not(:disabled)')));
    expect(mock.sent).toHaveLength(0);
    mock.control.output = JSON.stringify({ questions: [{
      content: { type: 'choice', skillId: 'en.reading.detail', passage: null, prompt: 'When did Mika run?',
        options: ['Thursday','Friday'], answer: 'B', level: null, explanation: 'On Friday 即星期五。' },
      evidence: { kind: 'quote', quote: 'Mika ran on Friday' },
    }] });
    await h.click('确认分析并生成 1 题');
    await see('待审核 1 题');
    expect(mock.sent).toHaveLength(1);
    expect(mock.sent[0]).toContain(excerpt);
    expect(mock.sent[0]).not.toContain('Tom');
    expect(field.value).toBe(text);
    expect(mock.sent[0]).not.toMatch(/私人读本|study.example/);
    await h.click('确认可用');
    await see('已收录');
    await h.click('题库练习');
    await see('私人读本');
    const item = h.repo.assessment(h.userId, 'en').library().items[0]!.origins[0]!;
    expect(item.provenance.url).toBe(url);
    await h.click('选择 AI 题 ' + item.id.slice(0, 8));
    await h.click('开始练习');
    await see('When did Mika run?');
    expect(has('参考答案')).toBe(false);
    await h.click('B. Friday');
    await h.click('交卷并查看解析');
    await see('答对 1 / 1 题');
    expect(has('原文依据')).toBe(true);
    expect(mock.sent).toHaveLength(1);
  } finally {
    globalThis.fetch = original;
    await h.cleanup();
  }
}, 50000);
