import { readingChecks } from '../../../../../gateway/src/modules/learning-progress/assessment/reading-checks.js';
import { expect, it } from 'bun:test';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it("阅读报告从原题暂停并恢复证据，区分重做、跨日新题和换轨记录", async () => {
  if (!process.env['LEXDISTILL_READING_REPORT_TEST']) {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '45000', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEXDISTILL_READING_REPORT_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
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
    const original = service.open({ mode: 'check', requestId: 'baseline' });
    const answers = original.items.map(item => {
      const content = readingChecks.find(q => q.externalId === item.externalId)?.content;
      if (content?.type !== 'choice') throw new Error('缺少判断题');
      return content.answer === 'B' ? 'C' : content.answer;
    });
    const graded = await service.answer(original.id, { answers, revision: 0, assistance: 'declared-solo' }, 'submit');
    const db = h.repo.getRawDb();
    const yesterday = new Date(Date.now() - 48 * 3600_000).toISOString();
    db.run('UPDATE assessment_papers SET opened_at=?,submitted_at=?', [yesterday, yesterday]);
    await h.click('我的学情');
    await see('自报独立首答');
    await see('90% 可信区间');
    await h.click('分项进度');
    await see('独立新材料 3 题');
    expect(has('跨天复现')).toBe(false);
    await h.click('英语阅读小测');
    await see('按原文关系看独立首答');
    expect(has('判成未提及')).toBe(true);
    const initial = service.profile();
    expect(has('本机例句 · 不计分')).toBe(true);
    expect(has('恰好两个')).toBe(false);
    await h.click('对照判断依据');
    await see('恰好两个');
    expect(has('没有说明购买日期')).toBe(true);
    expect(service.profile()).toEqual(initial);
    const index = initial.refs.findIndex(r => !r.correct);
    const wrong = initial.refs[index]!;
    await h.click('查看小测依据');
    await h.click('打开依据 ' + (index + 1));
    await see(graded.items[wrong.ordinal]!.prompt);
    expect(has('参考答案')).toBe(true);
    await h.click('暂停本题统计');
    await see('本题已移出画像统计');
    expect(service.profile().first.total).toBe(2);
    await h.click('我的学情');
    await see('暂不估计');
    expect(has('90% 可信区间')).toBe(false);
    expect(has('已排除 1 条')).toBe(true);
    expect(has('本机例句 · 不计分')).toBe(false);
    await h.click('题库与测验');
    await see('恢复本题统计');
    await h.click('恢复本题统计');
    await see('暂停本题统计');
    expect(service.profile().first.total).toBe(3);
    await h.click('我的学情');
    await see('换材料复测');
    expect(has('本机例句 · 不计分')).toBe(true);
    await h.click('换材料复测');
    await see('整卷作答');
    expect(has(graded.items[0]!.prompt)).toBe(false);
    await h.click('独立作答');
    for (let i=1; i<=3; i++) {
      await h.click('第 ' + i + ' 题');
      await h.click('B. False');
    }
    await h.click('交卷并查看解析');
    await see('交卷复盘');
    await h.click('我的学情');
    await see('已有跨日新材料记录');
    expect(service.profile().delayedNew.total).toBe(3);
    const reportBeforeWriting = service.profile();
    const writing = h.repo.writingReceipts.forSubmission(h.userId, 'dom-writing', 'en', {
      questionId: 'private-writing-id', userSubmission: 'private-writing-response',
      prompt: 'private-prompt', testedSkillId: 'en.grammar.subjunctive', model: 'sample-model',
    });
    await writing.claim();
    await writing.stage({
      questionId: 'private-writing-id', score: 90, isCorrect: true, mistakeRecorded: false,
      userSubmission: 'private-writing-response', correctAnswer: 'private-key', explanation: 'private-feedback',
    }, {
      skillId: 'en.grammar.subjunctive', modelId: 'sample-model', rubricVersion: 'textbook-grade-v1',
      gradedAt: new Date(Date.now() - 72 * 3600_000).toISOString(),
    });
    await writing.recover(() => { throw new Error('unexpected mistake'); });
    expect(service.profile()).toEqual(reportBeforeWriting);
    await h.click('全部作答依据');
    await see('共 7 条作答记录');
    expect(has('写作与翻译')).toBe(true);
    expect(has('练习评分 90/100')).toBe(true);
    expect(has('sample-model')).toBe(true);
    expect(has('private-')).toBe(false);
    expect(has('en.reading.contradiction_vs_missing')).toBe(true);
    expect(has('区分原文反驳与未提及')).toBe(true);
    await h.click('按来源与考点汇总');
    await see('内置小测 · 单选');
    expect(has('模型批改 1')).toBe(true);
    expect(has('练习评分 90/100')).toBe(false);
    expect(has('自报独立 · 新材料')).toBe(true);
    await h.click('返回逐条记录');
    await h.click('打开记录 1');
    await see('交卷复盘');
    await h.click('我的学情');
    await h.setTrack('ja');
    await see('当前语种尚无作答记录');
    expect(has('sample-model')).toBe(false);
    expect(has('en.reading.contradiction_vs_missing')).toBe(false);
    expect(has('90% 可信区间')).toBe(false);
    expect(h.gradeCalls()).toBe(0);
  } finally {
    await h.cleanup();
  }
}, 50000);
