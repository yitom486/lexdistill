import { useState } from 'react';
import type { AssessmentModel } from '@lexdistill/protocol';
import { useAgentRuntimeOptionsQuery } from '../queries/useAgentQueries.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { AgentRuntimeSelect } from './AgentRuntimeSelect.js';
import { Button } from './ui/button.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.js';

export function useTaskModel(initial: 'suggest' | 'saved' = 'suggest') {
  const globalRuntime = usePreferencesStore(s => s.agentRuntimeId);
  const [runtime, setRuntime] = useState('');
  const runtimeId = runtime || globalRuntime;
  const [model, setModel] = useState('');
  const [depth, setDepth] = useState<string | undefined>();
  const savedModel = usePreferencesStore(s => s.runtimeModels[runtimeId] ?? (s.agentRuntimeId === runtimeId ? s.coachModelId : ''));
  const savedDepth = usePreferencesStore(s => s.runtimeEfforts[runtimeId] ?? (s.agentRuntimeId === runtimeId ? s.coachEffort : ''));
  const list = useAgentRuntimeOptionsQuery(runtimeId);
  const models = list.data?.models ?? [];
  const modelId = model || savedModel || (initial === 'suggest' ? models[0]?.value : '') || '';
  const label = models.find(item => item.value === modelId)?.label;
  const options = useAgentRuntimeOptionsQuery(runtimeId, !!label, modelId);
  const efforts = options.data?.efforts ?? [];
  const effort = depth ?? savedDepth;
  const loading = list.isFetching || (!!label && options.isFetching);
  const message = () => {
    if (list.isPaused || (label && options.isPaused)) return '当前离线，连接后可刷新模型选项。';
    if (list.isError || list.data?.error || (label && (options.isError || options.data?.error))) {
      return '无法读取模型选项，请检查运行时、登录状态和网络后刷新。';
    }
    if (!models.length) return '当前运行时没有可用模型，请检查设置或切换运行时。';
    if (!modelId) return '请选择本次使用的模型。';
    if (!label || !options.data?.models.some(m => m.value === modelId)) return '所选模型不可用，请重新选择。';
    if (effort && !efforts.includes(effort)) return '所选思考深度不可用，请选择当前模型支持的深度。';
    return null;
  };
  const reason = loading ? null : message();
  const selection: AssessmentModel | null = !reason && !loading ? { runtimeId, modelId, effort: effort || null } : null;
  return {
    runtimeId, modelId, efforts, effort, selection, models, label, loading, reason,
    chooseRuntime: (id: string) => { setRuntime(id); setModel(''); setDepth(undefined); },
    chooseModel: (id: string) => { setModel(id); setDepth(undefined); },
    chooseEffort: setDepth,
    refresh: () => { void list.refetch(); if (label) void options.refetch(); },
  };
}

export function ModelPicker({ value: v, disabled }: { value: ReturnType<typeof useTaskModel>; disabled: boolean }) {
  return <div className="space-y-2">
    <div className="grid gap-2 sm:grid-cols-3">
      <AgentRuntimeSelect value={v.runtimeId} onValueChange={v.chooseRuntime} disabled={disabled} triggerClassName="w-full" />
      <Select value={v.modelId || null} onValueChange={id => { if (id) v.chooseModel(String(id)); }} disabled={disabled || !v.models.length}>
        <SelectTrigger aria-label="本次模型"><SelectValue placeholder="选择模型">{v.label || v.modelId || '选择模型'}</SelectValue></SelectTrigger>
        <SelectContent>{v.models.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
      </Select>
      <Select value={v.effort || '__default'} onValueChange={id => { if (id) v.chooseEffort(id === '__default' ? '' : String(id)); }}
        disabled={disabled || !v.label}>
        <SelectTrigger aria-label="本次思考深度"><SelectValue>{v.effort || '运行时默认深度'}</SelectValue></SelectTrigger>
        <SelectContent>
          <SelectItem value="__default">运行时默认深度</SelectItem>
          {v.efforts.map(e => <SelectItem value={e} key={e}>{e}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
    {v.loading && <p role="status" className="text-sm text-ink-muted">正在确认模型选项…</p>}
    {v.reason && <p role="alert" className="text-sm text-ink-soft">
      {v.reason}<Button variant="ghost" size="sm" disabled={disabled} onClick={v.refresh}>刷新选项</Button>
    </p>}
  </div>;
}
