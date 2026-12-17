import {
  CoachAdviceSchema, CoachRequestSchema, CoachResultSchema, ReadingCoachContextSchema,
  type CoachRequest, type ReadingCoachContext,
} from '@lexdistill/protocol';
import { activeTrack } from './active-track.js';
import { safeJsonParse } from '@lexdistill/shared';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { invalid, type Scope } from './item-versions.js';
import { modelTask, type AssessmentModelHost } from './model-requests.js';
import { readPaper } from './paper-actions.js';
import { readingProfile } from './reading-profile.js';

const systemPrompt = [
  '请用中文指导英语学习者辨别原文反驳与原文没有提到。只根据附带的统计选择一个方法和一项下一步练习。',
  '只返回严格 JSON，格式为 {"evidenceKeys":["round"],"method":"具体可执行的辨别方法","nextExercise":"下一次如何练习"}。',
  'evidenceKeys 只列出本次 evidence 中实际使用的 1 至 3 个 key。每段中文不超过 150 字。',
  'round 是指定试卷，first 是自报独立首答，repeat 是重做，assisted 是借助帮助，unknown 是条件不明，familiar 是熟悉材料。',
  'delayedNew 和 delayedSame 分别为间隔 24 小时以上的新材料和同题，属于前面分组的子集。不得累加各组。',
  'breakdown 是 first 按原文支持、反驳、未提及拆分的答对数和题量。missingAsFalse 为未提及判成反驳，falseAsMissing 为反驳判成未提及。',
  'null 或该类总数为 0 表示缺少证据，不能推断已掌握。引用分类结果时在 evidenceKeys 中注明 first。条件来自自报，题目没有校准。',
  '不要断言学习水平、预测分数、推断心理原因、虚构原题或个人经历。未给出的分组没有依据。不要使用工具、文件和网络。',
].join('\n');

export function coachSnapshot(deps: RepoDeps, scope: Scope, paperId: string) {
  return deps.sqlite.transaction(() => {
    if (scope.language !== 'en') invalid('目前只支持英语阅读小测复盘。');
    const goal = activeTrack(deps, scope);
    const paper = readPaper(deps, scope, paperId);
    if (paper.mode !== 'check' || paper.status !== 'submitted') invalid('仅能分析已交卷的阅读小测。');
    const profile = readingProfile(deps, scope);
    const valid = paper.review.filter((_, i) => {
      const item = paper.items[i]!;
      return item.sourceKind === 'bundled' && item.skillId === profile.skillId && item.state === 'approved';
    });
    if (!valid.length) invalid('本卷没有可用的阅读小测证据。');
    const evidence: ReadingCoachContext['evidence'] = [
      { key: 'round', correct: valid.filter(v => v.correct).length, total: valid.length },
    ];
    for (const key of ['first','repeat','assisted','unknown','familiar','delayedNew','delayedSame'] as const) {
      const result = profile[key];
      if (result.total) evidence.push({ key, correct: result.correct, total: result.total });
    }
    const value = ReadingCoachContextSchema.safeParse({
      intent: 'explain_after_submission', language: scope.language, skillId: profile.skillId, goal: goal.studyGoal,
      assistance: paper.assistance, evidence, breakdown: profile.first.total ? profile.breakdown : null,
    });
    if (!value.success) invalid('无法核对当前学习目标与证据，请检查学情档案。');
    const revision = evidenceHash('reading-coach-v1', scope.userId, scope.language, goal, paper.id, profile.inputVersion, value.data);
    return { context: value.data, revision };
  })();
}

export function coach(deps: RepoDeps, scope: Scope, raw: CoachRequest, revision: string, host: AssessmentModelHost) {
  const input = CoachRequestSchema.parse(raw);
  const current = () => {
    const snapshot = coachSnapshot(deps, scope, input.paperId);
    if (snapshot.revision !== revision) invalid('目标或作答证据已变化，请重新预览后再决定。');
    return snapshot.context;
  };
  return modelTask(deps, scope, host, {
    action: 'coach', input: { ...input, token: revision },
    prepare: () => ({ systemPrompt, message: JSON.stringify(current()) }),
    accept(text) {
      const result = CoachAdviceSchema.safeParse(safeJsonParse(text));
      const facts = current().evidence;
      if (!result.success || result.data.evidenceKeys.some(key => !facts.some(e => e.key === key))) {
        invalid('助教未提供可核对的依据或回复格式有误，本次建议未采用。');
      }
      return CoachResultSchema.parse({ requestId: input.requestId, ...result.data });
    },
  });
}
