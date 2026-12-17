import { act } from '../../toc/__tests__/dom-setup.js';
import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it("本机文件读取、开卷回执丢失重试和填空存档", async () => {
  if (!process.env['LEXDISTILL_IMPORT_FILE_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEXDISTILL_IMPORT_FILE_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [exit, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ exit, output: exit ? output.slice(-4000) : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const h = await bootDomBackend(true);
  const has = (text: string) => h.doc.body.textContent?.includes(text) === true;
  const see = (text: string) => h.waitFor(() => has(text));
  try {
    await h.click('题库与测验');
    await see('导入题库');
    await h.click('导入题库');
    const choose = async (file: File) => {
      const picker = h.doc.querySelector<HTMLInputElement>('input[type=file]')!;
      Object.defineProperty(picker, 'files', { value: [file], configurable: true });
      await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
      await h.settle();
    };
    await choose(new File([new Uint8Array([0xff, 0xfe, 0x00])], '失败.csv'));
    await see('读取失败');
    expect(h.repo.assessment(h.userId, 'en').library().items).toHaveLength(0);
    const item = { id: 'g1', language: 'en', type: 'fill', skillId: 'en.grammar.present',
      prompt: 'Where is the milk?', answers: ['in the fridge', 'in the refrigerator'], explanation: '两种说法都指冰箱。' };
    await choose(new File([JSON.stringify([item])], '英文语法.json'));
    expect(has('已载入 英文语法.json')).toBe(true);
    await h.click('本人原创');
    expect(has('已载入 英文语法.json')).toBe(true);
    await h.click('预览文件');
    await see('可写入 1');
    await h.click('确认导入');
    await see('已写入 1');
    await h.click('题库练习');
    await see('英文语法');
    await h.click('选择 g1');
    const fetcher = globalThis.fetch;
    let lost = true;
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetcher(input, init);
      if (lost && String(input).endsWith('/papers') && init?.method === 'POST') {
        lost = false;
        expect(response.ok).toBe(true);
        throw new Error('回执丢失');
      }
      return response;
    }, { preconnect: fetcher.preconnect });
    await h.click('开始练习');
    await see('请先在我的试卷中核对');
    await h.click('开始练习');
    await see('Where is the milk?');
    expect(has('in the refrigerator')).toBe(false);
    expect(has('in the fridge')).toBe(false);
    expect(h.repo.assessment(h.userId, 'en').list()).toHaveLength(1);
    await h.typeIn(h.doc.body, '我的答案', 'In the refrigerator');
    await h.click('交卷并查看解析');
    await see('答对 1 / 1 题');
    expect(has('两种说法都指冰箱。')).toBe(true);
    expect(has('参考答案 in the fridge')).toBe(true);
    expect(has('还接受 in the refrigerator')).toBe(true);
    expect(h.repo.assessment(h.userId, 'en').library().items[0]?.practiceCount).toBe(1);
    await h.click('我的学情');
    await see('全部作答依据');
    await h.click('全部作答依据');
    await see('文件导入 · 填空');
    await h.click('按来源与考点汇总');
    await see('条件未确认 1/1');
    expect(has('自报独立 · 新材料 1/1')).toBe(false);
  } finally {
    await h.cleanup();
  }
}, 50000);
