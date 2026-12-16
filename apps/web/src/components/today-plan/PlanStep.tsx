import {
  CheckCircle2, ArrowRight, BookPlus, Layers, Sparkles, Newspaper, Zap,
  AlertTriangle, ClipboardList, AudioLines,
} from 'lucide-react';
import type { DailyPlanStep, DailyPlanStepKind } from '@lexdistill/learner-core';
import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';
import { cn } from '../../lib/utils.js';

const STEP_ICONS: Record<DailyPlanStepKind, typeof Layers> = {
  NEW_WORDS: BookPlus,
  CARDS: Layers,
  GRAMMAR: Sparkles,
  READING: Newspaper,
  QUIZ: Zap,
  MISTAKES: AlertTriangle,
  PRACTICE_PLAN: ClipboardList,
  ALPHABET: AudioLines,
};

const STEP_KIND_LABEL: Record<DailyPlanStepKind, string> = {
  NEW_WORDS: '生词',
  CARDS: '闪卡',
  GRAMMAR: '语法',
  READING: '阅读',
  QUIZ: '测验',
  MISTAKES: '错题',
  PRACTICE_PLAN: '计划',
  ALPHABET: '发音',
};

interface PlanStepProps {
  step: DailyPlanStep;
  primary?: boolean;
  pending: boolean;
  onStart: (step: DailyPlanStep) => void;
  onMark: (step: DailyPlanStep) => void;
}

export function PlanStep({ step, primary, pending, onStart, onMark }: PlanStepProps) {
  const Icon = step.done ? CheckCircle2 : STEP_ICONS[step.kind];
  const progress = step.progressText ?? [step.currentCount, step.targetCount ?? 1].join('/');
  return (
    <div className={cn('flex flex-wrap items-center gap-4', !primary && 'border-t border-line-hairline py-4')}>
      <div className="flex min-w-0 flex-1 basis-60 items-start gap-3">
        {!primary && <Icon aria-hidden className={cn('mt-1 size-5', step.done ? 'text-ink-emerald-700-emerald-300' : 'text-ink-mute')} />}
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-ghost">
            {primary && <Badge variant="amber">下一步</Badge>}
            {step.done && <Badge variant="emerald">已完成</Badge>}
            {STEP_KIND_LABEL[step.kind]} · {progress}
          </div>
          <h2 className={cn('font-semibold text-ink', primary ? 'text-2xl' : 'text-base')}>{step.title}</h2>
          <p className="text-sm leading-relaxed text-ink-mute">{step.summary}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size={primary ? 'lg' : 'sm'} variant={primary ? 'default' : step.done ? 'ghost' : 'outline'}
          aria-label={(step.done ? '再练一次：' : '开始学习：') + step.title} onClick={() => onStart(step)}>
          {step.done ? '再练一次' : '开始'}
          {!step.done && <ArrowRight aria-hidden className="size-4" />}
        </Button>
        {!step.done && !step.courseUnitId && (
          <Button variant="ghost" size="sm" disabled={pending}
            aria-label={'记录已完成活动：' + step.title} onClick={() => onMark(step)}>
            记录已完成活动
          </Button>
        )}
      </div>
    </div>
  );
}
