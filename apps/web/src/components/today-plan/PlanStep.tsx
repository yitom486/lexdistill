import {
  CheckCircle2, ArrowRight, BookPlus, Layers, Sparkles, Newspaper, Zap,
  AlertTriangle, ClipboardList, AudioLines,
} from 'lucide-react';
import type { DailyPlanStep, DailyPlanStepKind } from '@lexdistill/learner-core';
import { Landscape } from './Landscape.js';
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
  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      <Button size={primary ? 'lg' : 'sm'} variant={primary ? 'default' : step.done ? 'ghost' : 'outline'}
        className={cn('rounded-lg', primary && 'h-10 gap-3 px-6')}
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
  );

  if (primary) return (
    <section className="relative isolate overflow-hidden rounded-2xl bg-land-sky px-6 py-6 @min-[48rem]/work:px-8">
      <div className="absolute inset-0 -z-10 hidden @min-[36rem]/work:block"><Landscape /></div>
      <div className="space-y-5 @min-[36rem]/work:w-[51%]">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-selection-ink">
          <Icon aria-hidden className="size-4" />
          下一步 · {STEP_KIND_LABEL[step.kind]} <span className="font-mono text-xs">{progress}</span>
        </div>
        <div className="space-y-2">
          <h2 className="text-2xl font-bold tracking-tight text-ink-deep @min-[48rem]/work:text-3xl">{step.title}</h2>
          <p className="text-sm leading-relaxed text-ink-mute">{step.summary}</p>
        </div>
        {controls}
      </div>
    </section>
  );

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-selection text-selection-ink">
          <Icon aria-hidden className="size-[18px]" />
        </span>
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-ink">{step.title}</h3>
            {step.done && <Badge variant="emerald">已完成</Badge>}
          </div>
          <p className="text-[13px] leading-relaxed text-ink-ghost">{step.summary}</p>
          <p className="text-xs font-medium text-ink-mute">{STEP_KIND_LABEL[step.kind]} · {progress}</p>
        </div>
      </div>
      {controls}
    </div>
  );
}
