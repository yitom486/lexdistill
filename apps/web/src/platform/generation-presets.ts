import { hashKey } from '@tanstack/react-query';
import { z } from 'zod';
import {
  DesktopPresetAdjustmentSchema, DesktopPresetResolutionSchema, GenerationPresetBudgetSchema, GenerationPresetPolicy,
  GenerationSuggestionSchema, GenerationTrackLevels, ResolvedGenerationPresetSchema,
  type GenerationPresetBudget, type TargetLanguageCode,
} from '@lexdistill/protocol';
import type { GenerationPreset, ResolvePresetInput } from '../queries/generation.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

const suggestion = z.object({ userId: z.literal(DEFAULT_USER_ID), data: GenerationSuggestionSchema }).strict();
export async function localGenerationSuggestion(language?: TargetLanguageCode) {
  const receipt = suggestion.safeParse(await invokeLocal('local_generation_suggestion', { language }));
  if (receipt.success) {
    const { data } = receipt.data;
    const selected = language ? data.language === language && data.languageBasis === 'user-selection'
      : data.languageBasis !== 'user-selection';
    if (selected && data.targetLevel === GenerationTrackLevels[data.language][0] &&
        (data.presetId === 'listening-focus') === (data.presetBasis === 'recent-mistakes')) return data;
  }
  throw new Error('出题建议与当前档案或语种不符，请重新读取。');
}

function mismatch(): never {
  throw new Error('出题预算与当前选择不符，请重新校验。');
}

type Adjustment = z.infer<typeof DesktopPresetAdjustmentSchema>;
export async function localGenerationBudget(input: Adjustment) {
  const request = DesktopPresetAdjustmentSchema.safeParse(input);
  if (!request.success) mismatch();
  const result = GenerationPresetBudgetSchema.safeParse(await invokeLocal('local_generation_budget', { input: request.data }));
  if (!result.success) mismatch();
  const budget = result.data;
  const { blueprint, budgetNote, maxAudio, maxAudioAttempts } = budget;
  // The panel sends all six selected counts, including explicit zeroes.
  if (input.presetId !== budget.presetId || input.presetVersion !== budget.presetVersion ||
      budgetNote.newQuestionsMax !== blueprint.totalItems || budgetNote.finalPaperItems !== blueprint.totalItems ||
      maxAudio !== blueprint.categoryCounts.LISTENING || maxAudioAttempts !== maxAudio * GenerationPresetPolicy.audioAttemptsPerItem ||
      hashKey([input.categoryCounts, input.listeningModes]) !== hashKey([blueprint.categoryCounts, blueprint.listeningModes])) mismatch();
  return budget;
}

export async function localResolvePreset(
  input: ResolvePresetInput, preset: GenerationPreset | undefined, preview: GenerationPresetBudget | undefined,
) {
  if (!preset || !preview || preset.id !== input.presetId || preview.presetVersion !== preset.version ||
      preview.presetId !== preset.id) mismatch();
  const request = DesktopPresetResolutionSchema.safeParse({ ...input, presetVersion: preset.version });
  if (!request.success) throw new Error('请检查出题预设、目标等级、模型和语音设置。');
  const result = ResolvedGenerationPresetSchema.safeParse(
    await invokeLocal('local_resolve_generation_preset', { input: request.data }));
  if (!result.success) mismatch();
  const { config, blueprint, budgetNote, presetId, presetVersion } = result.data;
  const expected = {
    language: input.language, targetLevel: input.targetLevel, modelId: request.data.modelId,
    promptVersion: preset.promptVersion, allowedAnswerTypes: preset.allowedAnswerTypes,
    maxQuestions: preview.budgetNote.newQuestionsMax, maxPaperItems: preview.budgetNote.finalPaperItems,
    maxAudio: preview.maxAudio, maxAudioAttempts: preview.maxAudioAttempts,
    maxDifficultyTier: GenerationPresetPolicy.maxDifficultyTier, maxPapers: GenerationPresetPolicy.maxPapers,
    categoryLimits: preview.blueprint.categoryCounts, textbookScopes: [],
    audio: preview.maxAudio > 0 ? request.data.audio : undefined,
  };
  if (presetId !== preset.id || presetVersion !== preset.version ||
      hashKey([config, blueprint, budgetNote]) !== hashKey([expected, preview.blueprint, preview.budgetNote])) mismatch();
  return result.data;
}
