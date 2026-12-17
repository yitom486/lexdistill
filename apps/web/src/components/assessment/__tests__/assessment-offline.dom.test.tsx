import { onlineManager } from '@tanstack/react-query';
import { act } from '../../toc/__tests__/dom-setup.js';
import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it("离线开卷、切换用户、暂存隔离和本地报告读取失败", async () => {
  if (!process.env['LEXDISTILL_ASSESSMENT_OFFLINE_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEXDISTILL_ASSESSMENT_OFFLINE_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [exit, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ exit, output: exit ? output.slice(-4000) : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const h = await bootDomBackend(true);
  const has = (text: string) => h.doc.body.textContent?.includes(text) === true;
  const see = (text: string) => h.waitFor(() => has(text));
  try {
    onlineManager.setOnline(false);
    const { useUserProfileStore } = await import('../../../stores/useUserProfileStore.js');
    const changeUser = async (userId: string) => {
      await act(async () => useUserProfileStore.setState(s => ({ profile: { ...s.profile, userId } })));
      await h.settle();
    };
    await h.click('题库与测验');
    await see('开始阅读小测');
    await h.click('开始阅读小测');
    await see('整卷作答');
    await h.click('A. True');
    await see('已答 1 / 3');
    const paper = h.repo.assessment(h.userId, 'en').list()[0]!;
    await changeUser('second');
    await see('开始阅读小测');
    expect(has('已答 1 / 3')).toBe(false);
    await h.click('我的试卷');
    await see('还没有试卷');
    expect(h.repo.assessment('second', 'en').list()).toHaveLength(0);
    await changeUser(h.userId);
    await see('已答 1 / 3');
    await h.click('第 2 题');
    await h.click('B. False');
    await h.click('第 3 题');
    await h.click('C. Not Given');
    await h.click('独立作答');
    await h.click('交卷并查看解析');
    await see('交卷复盘');
    expect(h.repo.assessment(h.userId, 'en').read(paper.id).answers).toEqual(['A','B','C']);
    await h.click('我的学情');
    await see('90% 可信区间');
    await changeUser('second');
    await see('暂不估计');
    expect(has('90% 可信区间')).toBe(false);
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/assessment/') && String(input).endsWith('/profile')) return Response.json({}, { status: 500 });
      return original(input, init);
    }, { preconnect: original.preconnect });
    await changeUser(h.userId);
    await see('无法核对阅读小测记录');
    expect(has('90% 可信区间')).toBe(false);
    expect(has('暂不估计')).toBe(false);
    expect(h.gradeCalls()).toBe(0);
  } finally {
    await h.cleanup();
    onlineManager.setOnline(true);
  }
}, 50000);
