import { z } from 'zod';
import {
  GenerationBlueprintSchema, GenerationConfigSchema, GenerationLevelSchema, GenerationListeningModeSchema,
} from './question-generation.js';

const config = GenerationConfigSchema.innerType().shape;
const blueprint = GenerationBlueprintSchema.innerType().shape;
export const GenerationTrackLevels = {
  ja: ['N5', 'N4', 'N3', 'N2', 'N1'],
  en: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
  ko: ['TOPIK_1', 'TOPIK_2', 'TOPIK_3', 'TOPIK_4', 'TOPIK_5', 'TOPIK_6'],
} as const satisfies Record<z.infer<typeof config.language>, readonly z.infer<typeof GenerationLevelSchema>[]>;

export const GenerationPresetPolicy = {
  levels: GenerationTrackLevels,
  modes: GenerationListeningModeSchema.options,
  audioAttemptsPerItem: 3,
  maxDifficultyTier: 3,
  maxPapers: 1,
} as const;

const adjustment = z.object({
  presetId: z.string().min(1).max(80),
  categoryCounts: blueprint.categoryCounts.optional(),
  listeningModes: blueprint.listeningModes,
}).strict();
const version = z.string().min(1).max(80);
export const ResolveGenerationPresetSchema = adjustment.extend({
  language: config.language, targetLevel: config.targetLevel, modelId: config.modelId, audio: config.audio,
});
// A desktop preview is model-free. Both desktop operations must use the version shown to the user.
export const DesktopPresetAdjustmentSchema = adjustment.extend({ presetVersion: version });
export const DesktopPresetResolutionSchema = ResolveGenerationPresetSchema.extend({ presetVersion: version });

const plan = z.object({
  presetId: adjustment.shape.presetId, presetVersion: version, blueprint: GenerationBlueprintSchema,
  budgetNote: z.object({ newQuestionsMax: config.maxQuestions, finalPaperItems: config.maxPaperItems }).strict(),
}).strict();
export const GenerationPresetBudgetSchema = plan.extend({
  maxAudio: config.maxAudio, maxAudioAttempts: config.maxAudioAttempts,
});
export const ResolvedGenerationPresetSchema = plan.extend({
  config: GenerationConfigSchema, objective: z.string().min(1).max(2000),
});
export const GenerationSuggestionSchema = z.object({
  language: config.language,
  languageBasis: z.enum(['user-selection', 'user-profile', 'visible-default']),
  targetLevel: GenerationLevelSchema, targetLevelBasis: z.literal('visible-default'),
  presetId: z.enum(['listening-focus', 'comprehensive']),
  presetBasis: z.enum(['recent-mistakes', 'visible-default']),
  textbookCount: z.number().int().nonnegative(), reasons: z.array(z.string().min(1)).length(4),
}).strict();

export type GenerationPresetBudget = z.infer<typeof GenerationPresetBudgetSchema>;
export type GenerationSuggestion = z.infer<typeof GenerationSuggestionSchema>;
