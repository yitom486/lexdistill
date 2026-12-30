import type { SkillMetric, SkillStatus } from './types.js';

/** 旧汇总没有题目身份。仅作为练习提醒，绝不等同于独立新题能力。 */
export function practiceStatus(metric: Pick<SkillMetric, 'totalAttempts' | 'consecutiveErrors' | 'proficiency'>): SkillStatus {
  const { totalAttempts, consecutiveErrors, proficiency } = metric;
  if (totalAttempts < 2 || !Number.isSafeInteger(totalAttempts)) return 'NORMAL';
  if (consecutiveErrors >= 2) return 'WEAKNESS';
  if (totalAttempts < 5) return 'NORMAL';
  if (proficiency < 0.6) return 'WEAKNESS';
  if (proficiency >= 0.85 && consecutiveErrors === 0) return 'STRENGTH';
  return 'NORMAL';
}
