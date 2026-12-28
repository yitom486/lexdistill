import { z } from 'zod';
import { DesktopDailyPlanSchema } from '@lexdistill/learner-core';
import {
  DesktopPracticeProposalSchema, PracticeGroupSchema, PracticePlanRunSchema, PracticePlanTemplateSchema, StudyGoalSchema, TargetLanguageSchema, TodayPracticeSchema, studyGoalLanguage, tutorTopic,
  type PracticeGroup, type TargetLanguageCode, type TutorTopic,
} from '@lexdistill/protocol';
import { BusinessError, err, getTodayString, ok } from '@lexdistill/shared';
import type { StudyBridge } from '../modules/learning-progress/application/next-study.js';

import { createDesktopCurriculum, type CurriculumRequest } from './desktop-curriculum.js';
import { createDesktopPreviewEvidence, type PreviewEvidenceRequest } from './desktop-preview.js';
import { createDesktopGrading, type GradingRequest } from './desktop-grading.js';
import { createDesktopGenerationTasks, type GenerationTasksRequest } from './desktop-generation-tasks.js';
import { createDesktopImportJobs, type ImportJobsRequest } from './desktop-import-jobs.js';
import { createDesktopDirectory, type DirectoryRequest } from './desktop-directory.js';
import { createDesktopPrinted, type PrintedRequest } from './desktop-printed.js';
import { createDesktopAnalysis, type AnalysisRequest } from './desktop-analysis.js';
import { createDesktopAssessment, type AssessmentRequest } from './desktop-assess.js';
import { createCoachRecords, type CoachRequest } from './desktop-coach-records.js';

export type StudyRequest =
  | CurriculumRequest
  | PreviewEvidenceRequest
  | GradingRequest
  | GenerationTasksRequest
  | ImportJobsRequest
  | DirectoryRequest
  | PrintedRequest
  | AnalysisRequest
  | AssessmentRequest
  | CoachRequest
  | { operation: 'studyRuns'; userId: string; language?: TargetLanguageCode | undefined }
  | { operation: 'studyPreview'; userId: string; language?: TargetLanguageCode | undefined; date: string }
  | { operation: 'studyCompletion'; userId: string; language?: TargetLanguageCode | undefined; date: string; stepId: string }
  | { operation: 'studyTemplates'; userId: string; language?: TargetLanguageCode | undefined; includeDisabled: boolean }
  | { operation: 'studyTemplate'; userId: string; templateId: string }
  | { operation: 'studyPlan' | 'studyProposal'; userId: string; language?: TargetLanguageCode | undefined }
  | { operation: 'studyTopics'; userId: string; language: TargetLanguageCode };

const count = z.number().int().nonnegative().safe();
const counts = { dueCardsCount: count, unresolvedMistakesCount: count };
const skill = z.string().min(1);
const observed = z.object({
  skillId: skill, name: z.string().min(1), attempts: count.positive(), correct: count,
  accuracy: z.number().min(0).max(1), lastPracticedAt: z.string().min(1).optional(),
}).strict().refine(row => row.accuracy === row.correct / row.attempts)
  .transform(({ lastPracticedAt, ...row }) => lastPracticedAt ? { ...row, lastPracticedAt } : row);
const unique = (rows: { skillId: string }[]) => new Set(rows.map(row => row.skillId)).size === rows.length;

function receipt(request: Extract<StudyRequest, { operation: 'studyPlan' | 'studyProposal' | 'studyTopics' | 'studyPreview' | 'studyCompletion' }>) {
  return {
    operation: z.literal(request.operation), userId: z.literal(request.userId),
    language: request.language ? z.literal(request.language) : TargetLanguageSchema,
  };
}

const failed = (reply: unknown) => z.object({ error: z.literal('stale') }).strict().safeParse(reply).success
  ? err(new BusinessError('E_ANALYSIS_SCOPE', '当前学习语种已变化，请重新核对。', 'LEARNER_STATE'))
  : err(new BusinessError('E_STUDY_READ', '无法核对本机学习计划和练习记录，请重试。', 'DATABASE'));

export type DesktopStudy = StudyBridge & { curriculum: ReturnType<typeof createDesktopCurriculum>; previewEvidence: ReturnType<typeof createDesktopPreviewEvidence>; grading: ReturnType<typeof createDesktopGrading>; generationTasks: ReturnType<typeof createDesktopGenerationTasks>; importJobs: ReturnType<typeof createDesktopImportJobs>; directory: ReturnType<typeof createDesktopDirectory>; printed: ReturnType<typeof createDesktopPrinted>; assess: ReturnType<typeof createDesktopAssessment> };
export function createStudyBridge(send: (request: StudyRequest) => Promise<unknown>): DesktopStudy {
  async function daily(request: Extract<StudyRequest, { operation: 'studyPreview' | 'studyCompletion' }>) {
    const { userId, date } = request;
    if (!z.string().date().safeParse(date).success) {
      return err(new BusinessError('E_INVALID_INPUT', '请使用有效的计划日期。', 'VALIDATION'));
    }
    const reply = await send(request);
    const parsed = z.object({
      ...receipt(request), date: z.literal(date), plan: DesktopDailyPlanSchema,
      ...(request.operation === 'studyCompletion' && { stepId: z.literal(request.stepId) }),
    }).strict().refine(({ plan, language }) => plan.userId === userId && plan.language === language &&
      plan.planDate === date && (request.operation === 'studyPreview' ||
        plan.steps.some(step => step.id === request.stepId && step.done))
    ).safeParse(reply);
    if (parsed.success) return ok(parsed.data.plan);
    if (request.operation === 'studyPreview') return failed(reply);
    const rejected = z.object({ error: z.enum(['stale', 'invalid']) }).strict().safeParse(reply);
    if (rejected.success) {
      return err(new BusinessError('E_INVALID_INPUT', rejected.data.error === 'stale'
        ? '当日计划中没有这一步，请刷新后重试。'
        : '无法完成该步骤。课程单元需根据真实学习和练习记录更新进度。', 'VALIDATION'));
    }
    return err(new BusinessError('E_STEP_UNCONFIRMED', '无法确认该步骤是否已完成，请先刷新计划核对。', 'DATABASE', false));
  }

  return {
    curriculum: createDesktopCurriculum(send),
    previewEvidence: createDesktopPreviewEvidence(send),
    grading: createDesktopGrading(send),
    generationTasks: createDesktopGenerationTasks(send),
    importJobs: createDesktopImportJobs(send),
    directory: createDesktopDirectory(send),
    printed: createDesktopPrinted(send),
    assess: createDesktopAssessment(send),
    analysis: createDesktopAnalysis(send),
    ...createCoachRecords(send),
    preview(userId, date = getTodayString(), language) {
      return daily({ operation: 'studyPreview', userId, language, date });
    },
    complete(userId, stepId, date = getTodayString(), language) {
      return daily({ operation: 'studyCompletion', userId, language, date, stepId });
    },
    async runs(userId, language) {
      const reply = await send({ operation: 'studyRuns', userId, language });
      const parsed = z.object({
        operation: z.literal('studyRuns'), userId: z.literal(userId), language: z.literal(language ?? null),
        runs: PracticePlanRunSchema.strict().array(),
      }).strict().refine(({ runs }) => new Set(runs.map(r => r.id)).size === runs.length &&
        runs.every(r => r.userId === userId && (!language || r.language === language) &&
          r.status === 'IN_PROGRESS' && r.completedAt === undefined)
      ).safeParse(reply);
      return parsed.success ? ok(parsed.data.runs) : failed(reply);
    },
    async templates(userId, language, includeDisabled = false) {
      const reply = await send({ operation: 'studyTemplates', userId, language, includeDisabled });
      const parsed = z.object({
        operation: z.literal('studyTemplates'), userId: z.literal(userId), language: z.literal(language ?? null),
        includeDisabled: z.literal(includeDisabled), templates: PracticePlanTemplateSchema.array(),
      }).strict().refine(({ templates }) => new Set(templates.map(t => t.id)).size === templates.length &&
        templates.every(t => t.userId === userId && (!language || t.language === language) && (includeDisabled || t.enabled))
      ).safeParse(reply);
      return parsed.success ? ok(parsed.data.templates) : failed(reply);
    },
    async template(userId, templateId) {
      const reply = await send({ operation: 'studyTemplate', userId, templateId });
      const parsed = z.object({
        operation: z.literal('studyTemplate'), userId: z.literal(userId), templateId: z.literal(templateId),
        template: PracticePlanTemplateSchema.refine(t => t.id === templateId && t.userId === userId).nullable(),
      }).strict().safeParse(reply);
      return parsed.success ? ok(parsed.data.template) : failed(reply);
    },
    async plan(userId, language) {
      const request = { operation: 'studyPlan', userId, language } as const;
      const reply = await send(request);
      const parsed = z.object({
        ...receipt(request), ...counts, studyGoal: StudyGoalSchema, today: TodayPracticeSchema,
        dailyTask: z.object({
          quizzesCount: count, cardsReviewedCount: count, readingCount: count, mistakesResolvedCount: count,
        }).strict(),
        attempts: count, observed: observed.array().max(3).refine(unique),
      }).strict().refine(r => {
        const goal = studyGoalLanguage(r.studyGoal);
        const prefix = r.language === 'ja' ? 'jp.' : r.language + '.';
        return (!goal || goal === r.language) && r.today.userId === userId && r.today.language === r.language &&
          r.observed.every(row => row.skillId.startsWith(prefix)) &&
          r.observed.reduce((total, row) => total + row.attempts, 0) <= r.attempts;
      }).safeParse(reply);
      if (!parsed.success) return failed(reply);
      const { operation: _, userId: _id, ...data } = parsed.data;
      return ok(data);
    },
    async proposal(userId, language) {
      const request = { operation: 'studyProposal', userId, language } as const;
      const reply = await send(request);
      const parsed = DesktopPracticeProposalSchema.safeParse(reply);
      if (!parsed.success || parsed.data.userId !== userId ||
          (language && parsed.data.language !== language)) return failed(reply);
      const { operation: _, userId: _id, ...data } = parsed.data;
      return ok(data);
    },
    async topics(userId, language) {
      const request = { operation: 'studyTopics', userId, language } as const;
      const reply = await send(request);
      const parsed = z.object({
        ...receipt(request), groups: z.record(z.string(), PracticeGroupSchema.array().nonempty()),
      }).strict().safeParse(reply);
      if (!parsed.success) return failed(reply);
      const groups = new Map<TutorTopic, PracticeGroup[]>();
      for (const [key, rows] of Object.entries(parsed.data.groups)) {
        const topic = tutorTopic(key);
        if (!topic || topic !== key) return failed(reply);
        groups.set(topic, rows);
      }
      return ok(groups);
    },
  };
}
