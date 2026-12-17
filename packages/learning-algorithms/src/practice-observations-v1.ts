import type { PracticeEntry, PracticeGroup } from '@lexdistill/protocol';

import { indexRepeats, repeatEvidence } from './mistake-follow-up.js';
import { practiceStage, practiceTransfer } from './practice-stage.js';

const empty = () => ({ correct: 0, total: 0 });

/**
 * 一次练习可覆盖多道子题。只按客观题的分母统计首答与重做。
 * 记录过一次不代表当时没有帮助，自评、待批改和模型判分独立保留。
 */
export function groupPracticeV1(entries: readonly PracticeEntry[]): PracticeGroup[] {
  const groups = new Map<string, PracticeGroup>();
  const independent = new Map<PracticeGroup, PracticeEntry[]>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.ref)) throw new Error('重复的作答证据');
    seen.add(entry.ref);
    const { task } = entry;
    const key = JSON.stringify([entry.source, entry.skillId, task?.kind, task?.type, task?.level]);
    let group = groups.get(key);
    if (!group) {
      group = {
        source: entry.source, skillId: entry.skillId, latestDay: entry.day,
        firstRecorded: empty(), repeated: empty(), uncertain: empty(),
        self: 0, model: 0, ungraded: 0, failed: 0,
        ...(task ? { task, conditions: {
          soloNew: empty(), soloKnown: empty(), assisted: empty(), unknown: empty(),
        } } : {}),
      };
      groups.set(key, group);
    }
    if (entry.day > group.latestDay) group.latestDay = entry.day;
    if (entry.grading === 'grading-failed') {
      group.failed += entry.total;
      continue;
    }
    if (entry.grading === 'model' || entry.grading === 'self' || entry.grading === 'ungraded') {
      group[entry.grading] += entry.total;
      continue;
    }
    if (entry.correct === null) throw new Error('缺少判分结果');
    const bucket = entry.grading !== 'key' || entry.seen === 'unknown' ? group.uncertain
      : entry.seen === 'first-recorded' ? group.firstRecorded : group.repeated;
    bucket.correct += entry.correct;
    bucket.total += entry.total;
    if (group.conditions) {
      const key = entry.assistance === 'assisted' ? 'assisted'
        : entry.assistance !== 'declared-solo' ? 'unknown'
        : entry.newMaterial && entry.seen === 'first-recorded' ? 'soloNew' : 'soloKnown';
      if (key === 'soloNew') {
        const rows = independent.get(group) ?? [];
        rows.push(entry);
        independent.set(group, rows);
      }
      group.conditions[key].correct += entry.correct;
      group.conditions[key].total += entry.total;
    }
  }
  const repeats = indexRepeats(entries);
  for (const group of groups.values()) {
    if (!group.conditions) continue;
    const first = independent.get(group) ?? [];
    group.stage = practiceStage(first);
    const { followUp, retention, anchor } = repeatEvidence(first, repeats);
    group.followUp = followUp;
    group.retention = retention;
    if (anchor) group.transfer = practiceTransfer(first, anchor);
  }
  return [...groups.values()];
}
