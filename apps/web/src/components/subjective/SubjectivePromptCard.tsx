import { Send, Loader2, Lightbulb } from 'lucide-react';
import { useLearningShell } from '../../hooks/useLearningShell.js';
import { Textarea } from '../ui/textarea.js';
import { Button } from '../ui/button.js';
import type { SubjectiveExercise } from '../../models/practice.js';
import type { SubjectiveGrading } from './useSubjectiveGrading.js';

interface PromptCardProps {
  exercise: SubjectiveExercise;
  grading: SubjectiveGrading;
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-sm text-ink-mute">
          {grading.currentPending ? '正在等待批改回执' : grading.unconfirmed ? '结果未确认。' + (grading.error ?? '可核对原提交。')
            : grading.gradingResult ? '批改完成' : grading.isGrading ? '另一题正在批改' :
              grading.inputSubmission && !grading.storageError ? '草稿已保存在本机' : '提交后由 AI 批改'}
        </p>
        {!grading.gradingResult && <Button onClick={grading.handleGradeSubmit} disabled={!grading.inputSubmission.trim() || grading.isGrading}>
          {grading.currentPending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          {grading.currentPending ? '批改中…' : grading.unconfirmed ? '核对并重试' : '提交批改'}
        </Button>}
      </div>
    </div>
  );
}
