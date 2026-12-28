import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GenerationTrackLevels, type TargetLanguageCode } from '@lexdistill/protocol';
import { useGenerationPresetsQuery, useGenerationSuggestionQuery } from '../../queries/generation.js';
import { QUERY_KEYS } from '../../queries/query-keys.js';
import { curriculumOptions } from '../../platform/curriculum.js';
import { usesLocalReview } from '../../platform/local-review.js';
import { localGenerationBudget } from '../../platform/generation-presets.js';

const silent = { DIALOGUE: 0, PASSAGE: 0, NEWS: 0 };
type Counts = Record<string, number>;

// The parent keys the form by owner and language. Editing never creates a generation task.
export function usePresetPlan(userId: string, track: TargetLanguageCode) {
  const local = usesLocalReview(userId);
  const presets = useGenerationPresetsQuery(userId);
  const suggestion = useGenerationSuggestionQuery(userId, track);
  const [applied, setApplied] = useState(false);
  const [presetId, setId] = useState('comprehensive');
  const [level, setLevel] = useState<string>(GenerationTrackLevels[track][0]);
  const [counts, setCounts] = useState<Counts>();
  const [modes, setModes] = useState<Counts>();
  const preset = presets.data?.find(p => p.id === presetId);
  const activeCounts = counts ?? preset?.categoryCounts ?? {};
  const listeningCount = activeCounts['LISTENING'] ?? 0;
  const activeModes = listeningCount ? modes ?? preset?.listeningModes ?? silent : silent;
  const adjustment = {
    presetId, presetVersion: preset?.version ?? '', categoryCounts: activeCounts,
    ...(listeningCount > 0 && { listeningModes: activeModes }),
  };
  const preview = useQuery({
    ...curriculumOptions, enabled: local && Boolean(preset), gcTime: 0, staleTime: Infinity,
    queryKey: [...QUERY_KEYS.GENERATION_TASKS, 'budget', adjustment],
    queryFn: () => localGenerationBudget(adjustment),
  });
  const select = (id: string) => {
    setId(id);
    setCounts(undefined);
    setModes(undefined);
  };
  const apply = () => {
    const row = suggestion.data;
    if (!row || row.language !== track || suggestion.isError) return;
    select(row.presetId);
    setLevel(row.targetLevel);
    setApplied(true);
  };
  const changeCounts = (next: Counts) => {
    setCounts(next);
    if (!next['LISTENING']) setModes(undefined);
  };
  // HTTP hosts historically show the sum and validate on submit.
  let budget = preview.data?.budgetNote;
  if (!local && preset) {
    const total = Object.values(activeCounts).reduce((sum, n) => sum + n, 0);
    budget = { newQuestionsMax: total, finalPaperItems: total };
  }
  const ready = Boolean(preset) && !presets.isError && (!local || preview.isSuccess);
  const customized = counts !== undefined || modes !== undefined;
  return { track, customized, presets, preset, presetId, select, suggestion, applied, apply, level, setLevel, listeningCount,
    activeCounts, activeModes, changeCounts, setModes, preview, budget, ready, local };
}
export type PresetPlan = ReturnType<typeof usePresetPlan>;
