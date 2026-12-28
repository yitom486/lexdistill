import type { ReactNode } from 'react';
import { GenerationTrackLevels } from '@lexdistill/protocol';
import { Button } from '../ui/button.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select.js';
import { PresetAdjustPanel } from './PresetAdjustPanel.js';
import type { PresetPlan } from './usePresetPlan.js';

export function PresetFields({ plan, busy = false, runtime, model, voices }: {
  plan: PresetPlan; busy?: boolean; runtime?: ReactNode; model?: ReactNode; voices?: ReactNode;
}) {
  const { presets, preset, suggestion, preview, budget } = plan;
  return (
    <>
      {suggestion.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {suggestion.error.message}
          <Button size="sm" variant="ghost" disabled={busy || suggestion.isFetching}
            onClick={() => void suggestion.refetch()}>重新读取建议</Button>
        </p>
      ) : suggestion.data && !plan.applied && (
        <div className="space-y-2 rounded-lg border border-line bg-surface p-3" aria-label="出题建议">
          <ul className="space-y-1 text-xs leading-5 text-ink-muted">
            {suggestion.data.reasons.map(reason => <li key={reason}>{reason}</li>)}
          </ul>
          <Button variant="outline" aria-label="应用建议" disabled={busy || !presets.isSuccess}
            onClick={plan.apply}>应用建议</Button>
        </div>
      )}
      {presets.isError && <p role="alert" className="text-sm text-destructive">{presets.error.message}
        <Button size="sm" variant="ghost" onClick={() => void presets.refetch()}>重新读取预设</Button>
      </p>}
      <div className={runtime ? 'grid gap-4 sm:grid-cols-2 lg:grid-cols-4' : 'grid gap-4 sm:grid-cols-2'}>
        {runtime}
        <label className="space-y-2 text-sm text-ink">预设
          <Select value={plan.presetId} onValueChange={value => { if (value) plan.select(value); }} disabled={busy}>
            <SelectTrigger aria-label="出题预设"><SelectValue>{preset?.name ?? plan.presetId}</SelectValue></SelectTrigger>
            <SelectContent>{presets.data?.map(item => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <label className="space-y-2 text-sm text-ink">目标等级
          <Select value={plan.level} onValueChange={value => { if (value) plan.setLevel(value); }} disabled={busy}>
            <SelectTrigger aria-label="目标等级"><SelectValue>{plan.level}</SelectValue></SelectTrigger>
            <SelectContent>{GenerationTrackLevels[plan.track].map(item => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        {model}
      </div>
      {plan.local && preview.isError ? (
        <p role="alert" className="text-sm text-destructive">{preview.error.message}
          <Button variant="ghost" size="sm" disabled={preview.isFetching} onClick={() => void preview.refetch()}>重新校验</Button>
        </p>
      ) : budget && preset ? (
        <p className="text-xs leading-5 text-ink-muted" aria-live="polite">
          {plan.customized ? '已自定义题量。' : preset.description}最多新生成 {budget.newQuestionsMax} 题（题库复用时实际更少），最终试卷固定 {budget.finalPaperItems} 题。
          {preview.data && (preview.data.maxAudio > 0
            ? `听力音频最多 ${preview.data.maxAudio} 段，最多尝试合成 ${preview.data.maxAudioAttempts} 次。`
            : '本次无需合成音频。')}
          {voices}
        </p>
      ) : !presets.isError && <p role="status">正在校验题量…</p>}
      {preset && <PresetAdjustPanel counts={plan.activeCounts} modes={plan.activeModes}
        onCounts={plan.changeCounts} onModes={plan.setModes} disabled={busy} />}
    </>
  );
}
