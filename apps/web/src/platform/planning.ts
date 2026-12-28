import { z } from 'zod';
import { DesktopDailyPlanSchema, unitsForTrack, type DailyStudyPlan, type CourseRouteSnapshot } from '@lexdistill/learner-core';
import { DailyWarmupSchema, type DailyWarmup, type WarmupCommand, LearnerLevelSchema, TargetLanguageSchema, type TargetLanguageCode } from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

const text = z.string().min(1);
const owner = z.literal(DEFAULT_USER_ID);
const scope = z.object({ userId: owner, language: TargetLanguageSchema });
const level = scope.extend({ data: z.object({ level: LearnerLevelSchema, hint: text }) });
const route = scope.extend({ data: z.object({
  units: z.array(z.object({
    unit: z.object({ id: text, track: TargetLanguageSchema }),
    status: z.enum(['available', 'locked', 'mastered']),
    progress: text, needsReview: z.boolean(),
  })).min(1),
  nextUpId: text.nullable(),
}) });

export async function localLevel(language: TargetLanguageCode) {
  const result = level.safeParse(await invokeLocal('local_level_info', { language }));
  if (!result.success || result.data.language !== language) throw new Error('等级信息与当前档案或语种不符。');
  return result.data.data;
}

export async function localRoute(language: TargetLanguageCode): Promise<CourseRouteSnapshot> {
  const result = route.safeParse(await invokeLocal('local_course_route', { language }));
  const invalid = new Error('课程路线与当前档案或语种不符。');
  if (!result.success || result.data.language !== language) throw invalid;
  const { units, nextUpId } = result.data.data;
  const catalog = unitsForTrack(language);
  if (units.length !== catalog.length || (units.find(u => u.status === 'available')?.unit.id ?? null) !== nextUpId) throw invalid;
  // Static descriptors come from the same course catalog used to build the host.
  return { nextUpId, units: units.map((row, index) => {
    const unit = catalog[index];
    if (!unit || unit.id !== row.unit.id || row.unit.track !== language ||
      (row.needsReview && row.status !== 'mastered')) throw invalid;
    return { ...row, unit };
  }) };
}

export async function localPlan(language: TargetLanguageCode, date?: string): Promise<DailyStudyPlan> {
  return parsePlan(await invokeLocal('local_daily_plan', { language, date: date ?? null }), language, date);
}

function parsePlan(payload: unknown, language: TargetLanguageCode, date?: string): DailyStudyPlan {
  const result = DesktopDailyPlanSchema.safeParse(payload);
  if (!result.success || result.data.userId !== DEFAULT_USER_ID || result.data.language !== language ||
      result.data.planDate !== (date ?? new Date().toISOString().slice(0, 10))) {
    throw new Error('今日计划的档案、语种、日期或进度不一致。');
  }
  return result.data;
}

const warmupReceipt = scope.extend({ planId: text, date: z.string().date(), data: DailyWarmupSchema });

export async function localWarmup(command: WarmupCommand, previous: DailyWarmup) {
  const result = warmupReceipt.safeParse(await invokeLocal('local_update_warmup', { command }));
  const invalid = new Error('热身回执与当前练习不符，请刷新核对。');
  if (!result.success || result.data.planId !== command.planId || result.data.date !== command.date ||
      result.data.language !== command.language) throw invalid;
  const { data } = result.data;
  const { action } = command;
  if (data.revision !== command.revision + 1 || data.goal !== previous.goal ||
      data.conversation !== previous.conversation || data.paused !== (action.type === 'pause') ||
      data.minutes !== (action.type === 'duration' ? action.minutes : previous.minutes) ||
      data.history.length !== previous.history.length + Number(action.type === 'answer') ||
      data.history.length * 2 > data.minutes || (data.current === null) !== (data.history.length * 2 === data.minutes)) {
    throw invalid;
  }
  if (action.type === 'answer') {
    const saved = data.history.at(-1);
    if (saved?.id !== action.itemId || saved.choice !== action.choice) throw invalid;
  } else if (action.type === 'replace') {
    if (!data.current || data.current.id === previous.current?.id || data.current.kind !== previous.current?.kind) throw invalid;
  } else if (action.type !== 'duration' && data.current?.id !== previous.current?.id) throw invalid;
  return data;
}

export async function localCompleteStep(command: {
  planId: string; language: TargetLanguageCode; date: string; stepId: string;
}) {
  const data = parsePlan(await invokeLocal('local_complete_plan_step', { command }), command.language, command.date);
  if (data.id !== command.planId || !data.steps.some(step => step.id === command.stepId && step.done)) {
    throw new Error('步骤回执与当前计划不符，请刷新核对。');
  }
  return data;
}
