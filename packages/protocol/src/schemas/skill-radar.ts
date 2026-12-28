import { z } from 'zod';
import { TargetLanguageSchema } from './profile.js';

const count = z.number().int().nonnegative().safe();
const fraction = z.number().min(0).max(1);
const metric = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    dimension: z.enum(['GRAMMAR', 'VOCABULARY', 'READING', 'LISTENING', 'NUANCE_PRAGMATIC']),
    proficiency: fraction,
    totalAttempts: count,
    correctAttempts: count,
    consecutiveErrors: count,
    status: z.enum(['NORMAL', 'STRENGTH', 'WEAKNESS']),
    lastPracticedAt: z.string().optional(),
  })
  .refine((m) => m.correctAttempts + m.consecutiveErrors <= m.totalAttempts);
const evidence = z.object({
  attempts: count,
  correct: count,
  observedSkillCount: count,
  accuracy: fraction.nullable(),
});
export const SkillRadarEnvelope = z.object({
  userId: z.string().optional(),
  targetLanguage: TargetLanguageSchema.optional(),
  allMetrics: z.array(metric),
  evidence: evidence.optional(),
});
