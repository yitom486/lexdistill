import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it("无模型、配置过期和远端错误分别展示，刷新可恢复且不自动发送", async () => {
  if (!process.env['LEXDISTILL_ASSESSMENT_RUNTIME_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEXDISTILL_ASSESSMENT_RUNTIME_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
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
    await see('大纲组卷');
    await h.click('大纲组卷');
    await h.click('检查大纲覆盖');
    await see('准备 AI 补题');
    const original = globalThis.fetch;
    let options: unknown = { models: [], efforts: [] };
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/options')) return Response.json(options);
      return original(input, init);
    }, { preconnect: original.preconnect });
    const generate = () => h.doc.querySelector<HTMLButtonElement>('button[aria-label="确认生成 1 题"]');
    await h.click('准备 AI 补题');
    await h.waitFor(() => !has('正在确认模型选项'));
    expect(has('当前运行时没有可用模型')).toBe(true);
    expect(generate()?.disabled).toBe(true);
    options = { models: [], efforts: [], error: 'sensitive details' };
    await h.click('刷新选项');
    await see('无法读取模型选项');
    expect(has('sensitive details')).toBe(false);
    expect(generate()?.disabled).toBe(true);
    options = { models: [{ label: 'Test', value: 'test-model' }], efforts: ['low'] };
    await h.click('刷新选项');
    await see('所选思考深度不可用');
    expect(generate()?.disabled).toBe(true);
    options = { models: [{ label: 'Test', value: 'test-model' }], efforts: ['medium'] };
    await h.click('刷新选项');
    await h.waitFor(() => generate()?.disabled === false);
    expect(h.repo.assessment(h.userId,'en').pending().items).toHaveLength(0);
    expect(h.repo.getRawDb().query('SELECT count(*) AS n FROM assessment_model_requests').get()).toEqual({ n: 0 });
  } finally {
    await h.cleanup();
  }
}, 50000);
