import { fakeTextModel } from '../../../../../gateway/src/__tests__/assessment-model-fixture.js';
import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it("交卷后学情预览、单次同意、关闭、切语种取消和重新进入", async () => {
  if (!process.env['LEXDISTILL_COACH_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEXDISTILL_COACH_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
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
    await see('开始阅读小测');
    await h.click('开始阅读小测');
    await see('整卷作答');
    expect(has('预览助教学情')).toBe(false);
    await h.click('独立作答');
    for (let i=1; i<=3; i++) {
      await h.click('第 ' + i + ' 题');
      await h.click('A. True');
    }
    await h.click('交卷并查看解析');
    await see('预览助教学情');
    expect(mock.sent).toHaveLength(0);
    await h.click('预览助教学情');
    await see('本轮发送的学习数据');
    await h.click('查看原始字段');
    const data = h.doc.querySelector('pre[aria-label="本轮学习数据"]')?.textContent;
    expect(data).toContain('explain_after_submission');
    expect(data).toContain('breakdown');
    expect(has('按原文关系看独立首答')).toBe(true);
    expect(data).not.toContain(h.userId);
    expect(mock.sent).toHaveLength(0);
    await h.click('关闭预览');
    await see('预览助教学情');
    expect(mock.sent).toHaveLength(0);
    const ready = () => h.waitFor(() => Boolean(h.doc.querySelector('button[aria-label="仅本次发送并获取建议"]:not(:disabled)')));
    await h.click('预览助教学情');
    await ready();
    mock.control.wait = true;
    await h.click('仅本次发送并获取建议');
    await h.waitFor(() => mock.sent.length === 1);
    await h.setTrack('ja');
    await h.waitFor(() => mock.events.includes('close'));
    expect(mock.events).toEqual(['stop','close']);
    expect(has('本轮发送的学习数据')).toBe(false);
    await h.setTrack('en');
    await see('预览助教学情');
    mock.control.wait = false;
    mock.control.output = JSON.stringify({ evidenceKeys: ['first'], method: '找出与陈述相反的原句。', nextExercise: '换材料做三道判断题。' });
    await h.click('预览助教学情');
    await ready();
    await h.click('仅本次发送并获取建议');
    await see('找出与陈述相反的原句。');
    expect(mock.sent).toHaveLength(2);
    expect(has('建议正文只在本页显示')).toBe(true);
    expect(JSON.parse(mock.sent[1]!)).toEqual(JSON.parse(data!));
    expect(mock.events).toEqual(['stop','close','close']);
    expect(has('仅本次发送并获取建议')).toBe(false);
    expect(mock.creates[0]!.sessionId).not.toBe(mock.creates[1]!.sessionId);
    await h.click('收起本次建议');
    expect(has('找出与陈述相反的原句。')).toBe(false);
    expect(has('预览助教学情')).toBe(true);
    await h.click('查看下次复测建议');
    await see('最近一次建议生成前后');
    expect(has('计入建议后的对照')).toBe(true);
    expect(has('查看小测依据')).toBe(true);
    expect(has('找出与陈述相反的原句。')).toBe(false);
  } finally {
    await h.cleanup();
  }
}, 50000);
