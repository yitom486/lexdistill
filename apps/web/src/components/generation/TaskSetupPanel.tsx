import { DEFAULT_AGENT_RUNTIME_ID } from '../../config/agent-runtimes.js';
import { useMemo, useState } from 'react';
import { Button } from '../ui/button.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select.js';
import { AgentRuntimeSelect } from '../AgentRuntimeSelect.js';
import { useAgentRuntimeOptionsQuery } from '../../queries/useAgentQueries.js';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';
import { useTtsStore } from '../../stores/useTtsStore.js';
import { PresetFields } from './PresetFields.js';
import { usePresetPlan } from './usePresetPlan.js';
import { useCreateGenerationTaskMutation,
  useResolvePresetMutation, useStartGenerationRunMutation } from '../../queries/generation.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';

function newHostTurn(): { sessionId: string; turnId: string } {
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return { sessionId: `ui-session-${stamp}-${rand}`, turnId: `ui-turn-${stamp}-${rand}` };
}

/**
 * 出题任务创建面板：预设＋等级＋模型＋语音，预算由后端计算验证。
 * 智能建议仅供确认，不擅自生效。
 */
export function TaskSetupPanel({ userId, track, onStarted }: {
  userId: string; track: TrackLanguage; onStarted: (taskId: string) => void;
}) {
  const plan = usePresetPlan(userId, track);
  const { preset, presetId, level, activeCounts, activeModes, listeningCount } = plan;
  const [model, setModel] = useState('');
  const [error, setError] = useState<string | null>(null);
  // 出题运行时：默认跟随全局选择；模型一律走该运行时的探针目录。
  const globalRuntimeId = usePreferencesStore((s) => s.agentRuntimeId);
  const [runtimeId, setRuntimeId] = useState('');
  const effectiveRuntimeId = runtimeId || globalRuntimeId || DEFAULT_AGENT_RUNTIME_ID;
  const runtimeOptions = useAgentRuntimeOptionsQuery(effectiveRuntimeId, true);
  const models = useMemo(() => runtimeOptions.data?.models ?? [], [runtimeOptions.data]);
  const modelsLoading = runtimeOptions.isPending;
  const savedModel = usePreferencesStore(s => s.runtimeModels[effectiveRuntimeId] ||
    (effectiveRuntimeId === s.agentRuntimeId ? s.coachModelId : ''));
  const chosenModel = model || savedModel || models[0]?.value || '';
  const modelReady = !runtimeOptions.isError && models.some(item => item.value === chosenModel);
  const preferredService = useTtsStore(s => s.preferredService);
  const ttsModelId = useTtsStore(s => s.modelId);
  const voiceMale = useTtsStore(s => s.voiceIdMale);
  const voiceFemale = useTtsStore(s => s.voiceIdFemale);
  const rate = useTtsStore(s => s.rate);
  const resolvePreset = useResolvePresetMutation(userId, preset, plan.preview.data);
  const createTask = useCreateGenerationTaskMutation(userId);
  const startRun = useStartGenerationRunMutation(userId);
  const busy = resolvePreset.isPending || createTask.isPending || startRun.isPending;
  const voicesReady = listeningCount === 0 || Boolean(voiceMale && voiceFemale && preferredService && ttsModelId);

  const start = async () => {
    if (!plan.ready || busy) return;
    setError(null);
    try {
      if (!modelReady) throw new Error('暂无可用出题模型，请检查所选运行时的模型配置。');
      if (!voicesReady) throw new Error('听力需要语音偏好中的服务、模型与男女声：请先在语音设置中配置。');
      const resolved = await resolvePreset.mutateAsync({
        presetId, language: track, targetLevel: level, modelId: chosenModel,
        ...(listeningCount > 0 ? { audio: { providerId: preferredService, modelId: ttsModelId,
          maleVoice: voiceMale, femaleVoice: voiceFemale, narratorVoice: voiceMale, speed: rate || 1, timeoutMs: 60000 } } : {}),
        categoryCounts: activeCounts, listeningModes: listeningCount > 0 ? activeModes : undefined,
      });
      const { sessionId, turnId } = newHostTurn();
      const created = await createTask.mutateAsync({ sessionId, turnId,
        config: { ...resolved.config, modelId: chosenModel, runtimeId: effectiveRuntimeId },
        blueprint: resolved.blueprint, objective: resolved.objective });
      await startRun.mutateAsync(created.taskId);
      onStarted(created.taskId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '启动出题失败');
    }
  };

  return (
    <div className="space-y-4 rounded-xl border border-line bg-surface p-4">
      <PresetFields plan={plan} busy={busy}
        runtime={<label className="space-y-2 text-sm text-ink">Agent 运行时
          <AgentRuntimeSelect
            value={effectiveRuntimeId}
            onValueChange={(value) => { if (value) { setRuntimeId(value); setModel(''); } }}
            disabled={busy}
          />
        </label>}
        model={<label className="space-y-2 text-sm text-ink">出题模型
          <Select value={model || '__default__'} onValueChange={value => value && setModel(value === '__default__' ? '' : value)} disabled={busy || modelsLoading}>
            <SelectTrigger aria-label="出题模型"><SelectValue>{models.find(item => item.value === chosenModel)?.label || chosenModel || '选择模型'}</SelectValue></SelectTrigger>
            <SelectContent><SelectItem value="__default__">{savedModel ? '跟随已选模型' : '运行时首选模型'}</SelectItem>
              {models.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>}
        voices={listeningCount > 0 && (voicesReady
          ? `听力使用语音偏好：男声 ${voiceMale} / 女声 ${voiceFemale} / 旁白 ${voiceMale}（默认同男声），服务 ${preferredService}。`
          : '听力需要语音偏好中的服务、模型与男女声：请先在语音设置中配置。')} />
      {(error || resolvePreset.isError || createTask.isError || startRun.isError) && (
        <p role="alert" className="text-xs leading-5 text-ink-rose-600">
          {error || (resolvePreset.error as Error | null)?.message || (createTask.error as Error | null)?.message || (startRun.error as Error | null)?.message}
        </p>
      )}
      {!modelsLoading && !modelReady && <p role="alert" className="text-sm text-destructive">
        {runtimeOptions.isError ? '读取模型目录失败，请检查运行时。' : '当前模型不可用，请重新选择出题模型。'}
        <Button size="sm" variant="ghost" onClick={() => void runtimeOptions.refetch()}>重试</Button>
      </p>}
      <Button onClick={() => void start()} disabled={busy || modelsLoading || !modelReady || !plan.ready} aria-label="开始出题">
        {busy ? '正在启动…' : modelsLoading ? '模型加载中…' : '开始出题'}
      </Button>
    </div>
  );
}
