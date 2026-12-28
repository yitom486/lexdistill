import { SkillRadarEnvelope } from '@lexdistill/protocol';
import type { SkillMetric, TargetLanguage } from './types.js';
import { practiceStatus } from './profile.js';
import { summarizeLearningEvidence } from './learning-evidence.js';

export type SkillRadarData = {
  allMetrics: SkillMetric[];
  evidence: Pick<
    ReturnType<typeof summarizeLearningEvidence>,
    'attempts' | 'correct' | 'observedSkillCount' | 'accuracy'
  >;
};

export function parseRadar(
  raw: unknown,
  userId: string,
  language: TargetLanguage,
  local: boolean
): SkillRadarData {
  const result = SkillRadarEnvelope.safeParse(raw);
  const invalid = new Error('技能画像与当前档案不符，请重新读取。');
  if (!result.success) throw invalid;
  const data = result.data;
  if (
    ((local || data.userId !== undefined) && data.userId !== userId) ||
    ((local || data.targetLanguage !== undefined) && data.targetLanguage !== language)
  )
    throw invalid;
  const prefix = language === 'ja' ? 'jp.' : language + '.';
  const rows = data.allMetrics.filter((m) => !/^(jp|en|ko)\./.test(m.id) || m.id.startsWith(prefix));
  if (new Set(rows.map((m) => m.id)).size !== rows.length) throw invalid;
  const expected = summarizeLearningEvidence(rows, language);
  if (local) {
    const summary = data.evidence;
    if (
      !summary ||
      rows.length !== data.allMetrics.length ||
      rows.some((m) => m.status !== practiceStatus(m)) ||
      summary.observedSkillCount !== expected.observedSkillCount ||
      summary.attempts !== expected.attempts ||
      summary.correct !== expected.correct ||
      summary.accuracy !== expected.accuracy
    )
      throw invalid;
    return { allMetrics: rows, evidence: summary };
  }
  const allMetrics = rows.map((m) => ({ ...m, status: practiceStatus(m) }));
  return { allMetrics, evidence: expected };
}
