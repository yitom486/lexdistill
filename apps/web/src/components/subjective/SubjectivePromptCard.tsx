import { Send, Loader2, Lightbulb } from 'lucide-react';
import { useLearningShell } from '../../hooks/useLearningShell.js';
import { Textarea } from '../ui/textarea.js';
import { Button } from '../ui/button.js';
import { ModelPicker, useTaskModel } from '../TaskModelPicker.js';
import { agentRuntimeLabel } from '../../config/agent-runtimes.js';
import type { SubjectiveExercise } from '../../models/practice.js';
import type { SubjectiveGrading } from './useSubjectiveGrading.js';

interface PromptCardProps {
  exercise: SubjectiveExercise;
  grading: SubjectiveGrading;
}

function WritingSubmission({ grading }: { grading: SubjectiveGrading }) {
  const picker = useTaskModel('saved');
  return <div className="space-y-3">
    {grading.notSent && <p role="alert" className="text-sm text-ink-rose-600">未能保存提交编号，答案尚未发送。</p>}
    <p className="text-sm text-ink-muted">提交后将把本题、参考答案和你的作答交给所选模型批改。</p>
    <ModelPicker value={picker} disabled={grading.isGrading} />
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p role="status" className="text-sm text-ink-mute">
        {grading.absent ? '未找到原回执。可选择模型重新提交。' : grading.isGrading ? '另一题正在批改'
          : grading.inputSubmission && !grading.storageError ? '草稿已保存在本机' : '提交后由 AI 批改'}
      </p>
      <Button onClick={() => picker.selection && grading.submit(picker.selection)}
        disabled={!grading.inputSubmission.trim() || grading.isGrading || !picker.selection}>
        <Send className="size-4" />提交批改
      </Button>
    </div>
  </div>;
}

function WritingReceipt({ grading }: { grading: SubjectiveGrading }) {
  const model = grading.requestModel;
  return <div className="space-y-2">
    {model && <p className="break-words text-sm text-ink-muted">
      本次批改 · {agentRuntimeLabel(model.runtimeId)} · {model.modelId} · {model.effort || '运行时默认深度'}
    </p>}
    {grading.currentPending ? <p role="status" className="flex items-center gap-2 text-sm">
      <Loader2 className="size-4 animate-spin" />{grading.verifying ? '正在核对本机回执…' : '批改中…'}
    </p> : grading.gradingResult ? <p role="status" className="text-sm text-ink-mute">批改完成</p> : <>
      {grading.notSent && <p role="alert" className="text-sm text-ink-rose-600">未能保存提交编号，本次重试未发送。</p>}
      <p role="status" className="text-sm text-ink-mute">结果未确认。{grading.error}</p>
      <p className="text-sm text-ink-muted">仅核对会查询本机记录。{model
        ? '重试会先核对，未找到回执时会再次发送给原模型。'
        : '旧草稿未保留模型选择，请先核对回执。'}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={grading.isGrading} onClick={grading.verify}>仅核对回执</Button>
        {model && <Button disabled={grading.isGrading} onClick={grading.retry}>核对并重试</Button>}
      </div>
    </>}
  </div>;
}

/** 题干作答卡（纯展示）：中文题干、作答输入、提交批改（批改期禁用）。 */
export function SubjectivePromptCard({ exercise, grading }: PromptCardProps) {
  const { trackName } = useLearningShell();
  return (
    <div className="space-y-5">
      <div className="space-y-3 rounded-xl bg-surface-dim p-5">
        <p className="whitespace-pre-wrap break-words text-lg font-semibold leading-relaxed text-ink">{exercise.chinesePrompt}</p>
        {exercise.contextHint && <p className="flex gap-2 text-sm leading-6 text-ink-mute">
          <Lightbulb className="mt-1 size-4 shrink-0 text-ember" />{exercise.contextHint}
        </p>}
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="subjective-answer" className="font-semibold text-ink">用{trackName}作答</label>
          <span className="text-xs tabular-nums text-ink-ghost">{grading.inputSubmission.length} / 20000</span>
        </div>
        <Textarea id="subjective-answer" rows={6} maxLength={20000} value={grading.inputSubmission}
          onChange={e => grading.setInputSubmission(e.target.value)} disabled={grading.currentPending}
          placeholder={'在这里写下你的' + trackName + '答案…'} className="border-line bg-surface text-base leading-8" />
      </div>
      {grading.currentPending || grading.unconfirmed || grading.gradingResult
        ? <WritingReceipt grading={grading} />
        : <WritingSubmission grading={grading} />}
    </div>
  );
}
