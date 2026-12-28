import { practiceEvidenceLimitation, type DailyStudyPlan, type LearnerRepository } from '@lexdistill/learner-core';
import type { AnalysisSnapshot } from '@lexdistill/learning';
import { type PracticeSuggestion, PracticeSetSize, TargetLanguageSchema, type PracticePlanRun, type PracticePlanTemplate, type TodayPractice, type PracticeGroup, type TutorTopic, type TargetLanguageCode } from '@lexdistill/protocol';
import { BusinessError, err, ok, type Result } from '@lexdistill/shared';
import type { CoachRecords } from './coach-records.js';
import { buildAnalysisSnapshot } from './learning-analysis.js';

type PlanInputs = Pick<AnalysisSnapshot, 'dailyTask' | 'studyGoal' | 'dueCardsCount' | 'unresolvedMistakesCount'> & {
  language: TargetLanguageCode;
  today: TodayPractice;
  observed: NonNullable<AnalysisSnapshot['practiceEvidence']>['skills'];
  attempts: number;
};

export interface StudyBridge extends CoachRecords {
  analysis(userId: string, language?: TargetLanguageCode): Promise<Result<AnalysisSnapshot, BusinessError>>;
  preview(userId: string, date?: string, language?: TargetLanguageCode): Promise<Result<DailyStudyPlan, BusinessError>>;
  complete(userId: string, stepId: string, date?: string, language?: TargetLanguageCode): Promise<Result<DailyStudyPlan, BusinessError>>;
  runs(userId: string, language?: TargetLanguageCode): Promise<Result<PracticePlanRun[], BusinessError>>;
  templates(userId: string, language?: TargetLanguageCode, includeDisabled?: boolean): Promise<Result<PracticePlanTemplate[], BusinessError>>;
  template(userId: string, templateId: string): Promise<Result<PracticePlanTemplate | null, BusinessError>>;
  plan(userId: string, language?: TargetLanguageCode): Promise<Result<PlanInputs, BusinessError>>;
  proposal(userId: string, language?: TargetLanguageCode): Promise<Result<PracticeSuggestion & { language: TargetLanguageCode }, BusinessError>>;
  topics(userId: string, language: TargetLanguageCode): Promise<Result<Map<TutorTopic, PracticeGroup[]>, BusinessError>>;
}

export interface StudyCoachRepository {
  studyBridge(userId: string): StudyBridge | undefined;
  topicGroups(userId: string, language: TargetLanguageCode): Map<TutorTopic, PracticeGroup[]>;
  assessment(userId: string, language: TargetLanguageCode): { todayPractice(): TodayPractice };
}

// Keep the recommendation engine authoritative. The model gets evidence, never a grant to open a paper.
function dailyAdvice({ result }: TodayPractice) {
  switch (result.state) {
    case 'resume':
      return { next: 'resume', daily: { state: result.state }, guidance: '继续今日未交卷的练习，不另开一轮。' };
    case 'submitted':
      return { next: 'review_result', daily: { state: result.state, correct: result.correct, total: result.total,
        assistance: result.assistance }, guidance: '今天已交卷，结合是否得到帮助复盘，不能据此推断独立掌握。' };
    case 'suggested': {
      const { skillId, reason, type, level, status, available, eligibleAt, recent } = result.plan;
      const daily = { skillId, reason, type, level, status, available, eligibleAt, recent };
      if (status === 'waiting') return { next: 'wait', daily, guidance: '尚未到复测时间，可先复习其他内容。' };
      if (status === 'short') return { next: 'find_material', daily, missing: PracticeSetSize - available,
        guidance: '题库中合适的新材料不足。可检索本地资料做辅助练习，不能当作独立复测。' };
      return { next: 'practice', daily, guidance: '今日学习有可用题组，建议在今日学习中开始。' };
    }
    case 'none':
      return null;
  }
}

async function localPlan(repo: LearnerRepository & Partial<StudyCoachRepository>, userId: string, requested?: TargetLanguageCode) {
  if (!repo.assessment) return err(new BusinessError('E_TOOL_UNSUPPORTED', '当前仓储不支持今日练习。', 'LEARNER_STATE'));
  const snapshot = await buildAnalysisSnapshot(repo, userId);
  if (!snapshot.ok) return snapshot;
  const { targetLanguage, studyGoal, dailyTask, practiceEvidence, weaknesses, dueCardsCount, unresolvedMistakesCount } = snapshot.value;
  const language = TargetLanguageSchema.parse(targetLanguage);
  if (requested && requested !== language) {
    return err(new BusinessError('E_ANALYSIS_SCOPE', '当前学习语种已变化，请重新核对。', 'LEARNER_STATE'));
  }
  const today = repo.assessment(userId, language).todayPractice();
  if (today.userId !== userId || today.language !== language) {
    return err(new BusinessError('E_ANALYSIS_SCOPE', '今日练习不属于当前学员或语种。', 'LEARNER_STATE'));
  }
  const focus = new Set(weaknesses.map(skill => skill.skillId));
  const observed = (practiceEvidence?.skills ?? []).filter(skill => focus.has(skill.skillId))
    .sort((a, b) => a.accuracy - b.accuracy || b.attempts - a.attempts || a.skillId.localeCompare(b.skillId))
    .slice(0, 3);
  if (!practiceEvidence) return err(new BusinessError('E_ANALYSIS_SCOPE', '缺少练习证据。', 'LEARNER_STATE'));
  return ok({ language, studyGoal, today, dailyTask, dueCardsCount, unresolvedMistakesCount,
    observed, attempts: practiceEvidence.attempts });
}

export async function nextStudy(repo: LearnerRepository & Partial<StudyCoachRepository>, userId: string, requested?: TargetLanguageCode) {
  const reader = repo.studyBridge?.(userId);
  const result = await (reader ? reader.plan(userId, requested) : localPlan(repo, userId, requested));
  if (!result.ok) return result;
  const { today, ...facts } = result.value;
  const { unresolvedMistakesCount, dueCardsCount, observed } = facts;
  const evidence = { ...facts, day: today.day, limitation: practiceEvidenceLimitation };
  const daily = dailyAdvice(today);
  if (daily) return ok({ ...evidence, ...daily });
  if (unresolvedMistakesCount) return ok({ ...evidence, next: 'review_mistakes', guidance: '先用 mistakes.list 核对未解决的错题。' });
  if (dueCardsCount) return ok({ ...evidence, next: 'review_cards', guidance: '用 flashcards.due 选择到期卡，等学习者实际作答与评分。' });
  if (observed.length) return ok({ ...evidence, next: 'find_material', guidance: '从已练习的薄弱项选择一个，结合本地资料换例句练习。' });
  return ok({ ...evidence, next: 'diagnose', guidance: '没有足够证据定位待巩固项。先做一道简短诊断题，等作答后再调整。' });
}
