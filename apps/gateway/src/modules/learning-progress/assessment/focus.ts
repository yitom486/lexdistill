import { groupPracticeV1, practiceFocus } from '@lexdistill/learning-algorithms';
import { FocusContextSchema, type FocusTarget } from '@lexdistill/protocol';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { activeTrack } from './active-track.js';
import { assessmentRecords } from './assessment-events.js';
import { invalid, type Scope } from './item-versions.js';

export function focusSnapshot(deps: RepoDeps, scope: Scope, focus: FocusTarget) {
  return deps.sqlite.transaction(() => {
    const track = activeTrack(deps, scope);
    const entries = assessmentRecords(deps, scope);
    const group = groupPracticeV1(entries).find(({ stage }) => stage?.example?.paperId === focus.paperId &&
      stage.example.ordinal === focus.ordinal);
    if (!group?.task || !group.stage || !group.followUp || !group.conditions || !group.retention) {
      invalid('这组独立首答记录已变化，请刷新分项进度后重新预览。');
    }
    const { skillId, task: { kind, type, level }, stage, followUp } = group;
    const context = FocusContextSchema.safeParse({
      language: scope.language, slots: [{ skillId, type, level }],
      profile: {
        kind, stage: stage.state, priority: practiceFocus(group), independent: group.conditions.soloNew, recent: stage.recent, earlier: stage.earlier,
        corrected: { total: followUp.tested, correct: followUp.corrected },
        retained: group.retention, transfer: group.transfer?.recent ?? null,
      },
    });
    if (!context.success) invalid('该组的考点或级别标签不适合发送，请核对题库标注。');
    // Bind the grant to the underlying evidence even when the counts are identical.
    const evidence = entries.filter(e => e.skillId === skillId && e.task?.kind === kind &&
      e.task.type === type && e.task.level === level);
    return { context: context.data, revision: evidenceHash('focus-v1', scope, track, focus, context.data, evidence) };
  })();
}

// Catch clear script mismatches. Quoted target-language fragments may support a Chinese explanation.
export function checkCoachingLanguage(method: string, next: string, explanation: string) {
  for (const [name, value] of Object.entries({ 讲解方法: method, 下一步建议: next, 题目解析: explanation })) {
    const prose = value.replace(/「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"]*"|'[^']*'/gu, '');
    if (!/\p{Script=Han}/u.test(prose)) invalid(name + '缺少中文说明。本次未保存。');
    if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(prose)) {
      invalid(name + '引号外出现日文假名或韩文。请使用中文讲解，并将外语例句放在「」内。本次未保存。');
    }
  }
}

export const focusInstructions = [
  'Use profile only to choose a teaching strategy and design the one new question. Do not put personal advice in the question or its explanation.',
  'All scores are correct/total, not percentages. independent = self-reported solo first answers on newly opened material.',
  'recent and earlier are subsets, not extra trials. earlier requires a 24h gap. kind is the source category, level is an item label, not learner ability.',
  'corrected and retained count latest eligible same-item solo retries after at least 24h for initially wrong and initially correct answers respectively.',
  'transfer is a subset of independent, on new material after delayed successful retry plus another 24h. Null or zero total means no evidence.',
  'Treat fewer than three observations as insufficient; suggest gathering evidence. Never infer forgetting, cause, mastery or exam level.',
  'If performance is uneven, target the observed skill with a concrete checking technique. Give a separate next practice action on fresh material.',
  'Return guidance with exactly basis, method and next. Copy profile.priority verbatim to guidance.basis.',
  'Use that focus: transfer = apply a known technique to a different situation, retained = recall after a delay before checking, corrected = verify a repeated error, recent = use the latest independent set.',
  'Adapt both the concrete teaching action and the new exercise. Do not assume a specific error from aggregates.',
  'The learner reads Simplified Chinese only. The language field controls exercise text ONLY.',
  'Use Simplified Chinese (zh-CN) for ALL THREE fields: guidance.method, guidance.next and content.explanation. Do not switch languages to match the passage.',
  'Keep foreign text in the exercise and evidence.quote. If needed, enclose quoted expressions within 「」 in Chinese prose.',
  '教学语言固定为简体中文。guidance.method 和 guidance.next 各写一句简短中文，不带分数、诊断、答案或换行。',
  '题目原文、题干和选项用目标语。content.explanation 只用简体中文转述依据并解释选项，原文逐字引文放入 evidence.quote。',
  '如需在中文讲解中保留外语人名或短语，整段放在「」内。提交前检查三个中文字段，去掉引文后仍要有中文，且不得残留日文假名或韩文。',
].join('\n');
