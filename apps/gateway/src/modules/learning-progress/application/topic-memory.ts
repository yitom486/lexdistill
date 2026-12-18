import type { PracticeGroup, TutorActivity, TutorTopic } from '@lexdistill/protocol';
import { practiceReason, priority } from './practice-reason.js';

const score = () => ({ correct: 0, total: 0 });
function add(sum: ReturnType<typeof score>, part: ReturnType<typeof score>) {
  sum.correct += part.correct;
  sum.total += part.total;
}

function summarize(topic: TutorTopic, groups: PracticeGroup[], activity?: TutorActivity) {
  const counts = { soloNew: score(), soloKnown: score(), assisted: score(), unknown: score() };
  let modelReviewed = 0, selfReported = 0;
  let lastPracticeDay: string | null = null;
  let reason: keyof typeof priority = 'unknown';
  for (const group of groups) {
    if (group.conditions) {
      for (const key of ['soloNew', 'soloKnown', 'assisted', 'unknown'] as const) {
        add(counts[key], group.conditions[key]);
      }
    } else {
      // A first recorded attempt does not establish independent work.
      for (const part of [group.firstRecorded, group.repeated, group.uncertain]) add(counts.unknown, part);
    }
    modelReviewed += group.model;
    selfReported += group.self;
    if (!lastPracticeDay || lastPracticeDay < group.latestDay) lastPracticeDay = group.latestDay;
    const candidate = practiceReason(group);
    if (candidate !== 'unknown' && (reason === 'unknown' || priority[candidate] < priority[reason])) reason = candidate;
  }
  const strategy = reason === 'unknown' ? 'diagnose' : reason === 'reproduced' ? 'maintain' : reason;
  return {
    rank: priority[reason],
    summary: { topic, strategy, followUps: activity?.followUps ?? 0, lastTutoredAt: activity?.lastTutoredAt ?? null,
      lastPracticeDay, ...counts, modelReviewed, selfReported },
  };
}

export function topicMemory(activity: TutorActivity[], evidence: ReadonlyMap<TutorTopic, PracticeGroup[]>) {
  const usage = new Map(activity.map(row => [row.topic, row] as const));
  const topics = [...new Set([...evidence.keys(), ...usage.keys()])]
    .map(topic => summarize(topic, evidence.get(topic) ?? [], usage.get(topic)))
    .sort((a, b) => a.rank - b.rank ||
      (b.summary.lastPracticeDay ?? '').localeCompare(a.summary.lastPracticeDay ?? '') ||
      a.summary.topic.localeCompare(b.summary.topic))
    .map(row => row.summary);
  if (!topics.length) return undefined;
  return { topics, guidance: '按专题内优先处理的练习组排序。追问仅计留存答疑轮次。依据独立新题规划，重做、辅助和条件未知的结果分开看。诊断不代表薄弱，今日任务和复测时间优先。' };
}
