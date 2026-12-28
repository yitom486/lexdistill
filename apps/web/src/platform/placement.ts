import { z } from 'zod';
import { blueprintFor } from '@lexdistill/learning';
import { LEVEL_ORDER } from '@lexdistill/learner-core';
import { LearnerLevelSchema, type LearnerLevel, type TargetLanguageCode } from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

export type PlacementTarget = { language: TargetLanguageCode; targetLevel: LearnerLevel };
export type PlacementPaper = PlacementTarget & { runId: string; examId: string };

const text = z.string().trim().min(1);
const count = z.number().int().nonnegative().safe();
const owner = z.literal(DEFAULT_USER_ID);
const group = z.object({
  key: text, label: text, items: count.positive(), minCorrect: count, graded: count, correct: count,
  distinct: count, thin: z.boolean(), met: z.boolean(),
});
const result = z.object({
  level: LearnerLevelSchema, passed: z.boolean(), accuracy: z.number().min(0).max(1), graded: count,
  blueprintVersion: text, groups: z.array(group), uncoveredGroups: z.array(text),
  distinctItems: count, failReasons: z.array(text),
});

export async function localStartPlacement({ language, targetLevel }: PlacementTarget) {
  const blueprint = blueprintFor(language, targetLevel);
  if (!blueprint) throw new Error('请选择有效的目标档位。');
  const scope = { userId: owner, language: z.literal(language) };
  const response = z.object({
    ...scope,
    data: z.object({
      runId: text,
      exam: z.object({
        ...scope, id: text, runId: text, status: z.literal('pending'), targetLevel: z.literal(targetLevel),
        createdAt: z.string().datetime(),
        blueprint: z.object({
          version: z.literal(blueprint.version), track: z.literal(language), targetLevel: z.literal(targetLevel),
          totalItems: z.literal(blueprint.totalItems), overallPass: z.literal(blueprint.overallPass),
        }),
      }),
    }),
  }).safeParse(await invokeLocal('local_start_placement', { language, targetLevel }));
  if (!response.success || response.data.data.runId !== response.data.data.exam.runId) {
    throw new Error('开考回执与当前档案或试卷不符，请重新进入定级考。');
  }
  return response.data.data;
}

export async function localFinishPlacement({ language, targetLevel, examId, runId }: PlacementPaper) {
  const blueprint = blueprintFor(language, targetLevel);
  const response = z.object({
    userId: owner, language: z.literal(language),
    data: z.object({ examId: z.literal(examId), runId: z.literal(runId), result }),
  }).safeParse(await invokeLocal('local_finish_placement', { language, examId, runId }));
  const invalid = new Error('交卷回执与本次考试不符，请重新读取档位。');
  if (!response.success || !blueprint) throw invalid;
  const r = response.data.data.result;
  const uncovered = r.groups.filter(g => g.distinct === 0).map(g => g.key);
  if (r.graded !== blueprint.totalItems || r.blueprintVersion !== blueprint.version ||
      r.distinctItems > r.graded || r.groups.length !== blueprint.groups.length ||
      r.groups.reduce((n, g) => n + g.graded, 0) > r.graded ||
      r.groups.some((g, i) => {
        const b = blueprint.groups[i]!;
        return g.key !== b.key || g.label !== b.label || g.items !== b.items || g.minCorrect !== b.minCorrect ||
          g.correct > g.graded || g.distinct > g.graded || g.thin !== (g.distinct < g.items) ||
          g.met !== (!g.thin && g.graded > 0 && g.correct >= g.minCorrect);
      }) || uncovered.length !== r.uncoveredGroups.length || uncovered.some((key, i) => key !== r.uncoveredGroups[i]) ||
      r.passed !== (r.failReasons.length === 0) ||
      (r.passed && (r.accuracy < blueprint.overallPass || r.groups.some(g => !g.met) ||
        LEVEL_ORDER.indexOf(r.level) < LEVEL_ORDER.indexOf(targetLevel)))) throw invalid;
  return r;
}
