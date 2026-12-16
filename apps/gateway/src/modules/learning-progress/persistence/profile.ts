import { eq, and } from 'drizzle-orm';
import {
  ok,
  err,
  type Result,
  BusinessError,
  translateToBusinessError,
  nowIso,
  isOk,
} from '@lexdistill/shared';
import type {
  SkillDimension,
  SkillMetric,
  SkillStatus,
  LearnerProfileSnapshot,
  LearnerProfile,
} from '@lexdistill/learner-core';
import { isExamGoal, studyGoalLanguage, StudyGoalSchema, TargetLanguageSchema, JlptLevelSchema, UpdateLearnerProfileSchema } from '@lexdistill/protocol';
import {
  learnerProfiles,
  learnerLanguageProfiles,
  skillMetrics,
} from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { normalizeTrackLanguage, inferLanguageFromSkillId } from '@lexdistill/shared';
import {
  ensureLanguageProfile,
  mirrorLanguageProfileToMain,
} from '@lexdistill/storage-sqlite';

/**
 * 画像域（由 DrizzleLearnerRepository 搬迁而来，行为不变）。
 * 跨域调用一律走 `deps.repo`（接口方法）；同域 helper 从 profile-internals import。
 */

/** word_level_filter_json → JLPT 集合；坏值/空一律回 null（自动定级），读侧永不抛。 */
function parseWordLevelFilter(raw: unknown): LearnerProfile['wordLevelFilter'] {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  } else if (raw != null && !Array.isArray(raw)) {
    return null;
  }
  if (value == null) return null;
  const parsed = JlptLevelSchema.array().max(5).safeParse(value);
  return parsed.success ? [...new Set(parsed.data)] : null;
}

/**
 * 获取或初始化学习者基础档案（主表 + 当前语种档案合并）
 */

const SKILL_DIMENSIONS: readonly SkillDimension[] = [
  'VOCABULARY',
  'GRAMMAR',
  'LISTENING',
  'NUANCE_PRAGMATIC',
  'READING',
];
const SKILL_STATUSES: readonly SkillStatus[] = ['STRENGTH', 'NORMAL', 'WEAKNESS'];

/** DB TEXT 列 → 联合类型；损坏值回退中性默认（读侧永不抛，种子/正常写入不受影响）。 */
function coerceSkillDimension(value: unknown): SkillDimension {
  return (SKILL_DIMENSIONS as readonly unknown[]).includes(value)
    ? (value as SkillDimension)
    : 'VOCABULARY';
}

function coerceSkillStatus(value: unknown): SkillStatus {
  return (SKILL_STATUSES as readonly unknown[]).includes(value)
    ? (value as SkillStatus)
    : 'NORMAL';
}
export async function getLearnerProfile(
  deps: RepoDeps,
  userId: string,
  langOverride?: string
): Promise<Result<LearnerProfile, BusinessError>> {
  try {
    const rows = await deps.db
      .select()
      .from(learnerProfiles)
      .where(eq(learnerProfiles.userId, userId))
      .limit(1);

    if (rows.length > 0) {
      const row = rows[0]!;
      const language = normalizeTrackLanguage(langOverride ?? row.targetLanguage);
      const langRow = ensureLanguageProfile(deps, userId, language,
        language === normalizeTrackLanguage(row.targetLanguage) ? row : undefined);

      return ok({
        userId: row.userId,
        displayName: row.displayName || '学习者',
        targetLanguage: language,
        studyGoal: StudyGoalSchema.parse(langRow.studyGoal),
        conversationGoal: langRow.studyGoal === 'DAILY_CONVERSATION' || langRow.conversationGoal,
        examTargetScore: langRow.examTargetScore,
        examDate: langRow.examDate,
        learnerLevel: (langRow.learnerLevel as LearnerProfile['learnerLevel']) || 'BEGINNER',
        overallLevel: langRow.overallLevel,
        overallProficiency: langRow.overallProficiency,
        streakDays: langRow.streakDays,
        maxStreakDays: langRow.maxStreakDays,
        lastActiveDate: langRow.lastActiveDate,
        retentionRate: langRow.retentionRate,
        dailyGoalQuizzes: langRow.dailyGoalQuizzes,
        dailyGoalCards: langRow.dailyGoalCards,
        dailyGoalNewWords: langRow.dailyGoalNewWords ?? 10,
        wordLevelFilter: parseWordLevelFilter(langRow.wordLevelFilterJson),
        totalStudyMinutes: langRow.totalStudyMinutes,
        totalCardsReviewed: langRow.totalCardsReviewed,
        totalQuizzesAnswered: langRow.totalQuizzesAnswered,
        updatedAt: langRow.updatedAt || row.updatedAt,
      });
    }

    const defaultProfile: LearnerProfile = {
      userId,
      displayName: '学员 ' + userId.slice(-4),
      targetLanguage: 'en',
      studyGoal: 'CET6',
      conversationGoal: false, examTargetScore: null, examDate: null,
      learnerLevel: 'NOVICE',
      overallLevel: '待评测',
      overallProficiency: 0,
      streakDays: 0,
      maxStreakDays: 0,
      lastActiveDate: null,
      retentionRate: 1.0,
      dailyGoalQuizzes: 5,
      dailyGoalCards: 10,
      dailyGoalNewWords: 10,
      wordLevelFilter: null,
      totalStudyMinutes: 0,
      totalCardsReviewed: 0,
      totalQuizzesAnswered: 0,
      updatedAt: nowIso(),
    };

    deps.db.transaction(tx => {
      tx.insert(learnerProfiles).values(defaultProfile).onConflictDoNothing().run();
      ensureLanguageProfile({ db: tx }, userId, 'en', defaultProfile);
    });
    return deps.repo.getLearnerProfile(userId, langOverride);
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'getLearnerProfile',
        entityId: userId,
      })
    );
  }
}

/**
 * 更新学习者档案：目标/等级/配额写入当前语种行；切换 targetLanguage 时镜像新语种行
 */
export async function updateLearnerProfile(
  deps: RepoDeps,
  userId: string,
  input: Partial<LearnerProfile>
): Promise<Result<LearnerProfile, BusinessError>> {
  try {
    const currentRes = await deps.repo.getLearnerProfile(userId);
    if (!isOk(currentRes)) return currentRes;
    const parsed = UpdateLearnerProfileSchema.safeParse(input);
    if (!parsed.success) return err(new BusinessError('E_INVALID_INPUT', '学习目标或日期格式无效。', 'VALIDATION'));
    const goalLanguage = input.studyGoal && studyGoalLanguage(input.studyGoal);
    const language = input.targetLanguage ?? goalLanguage ?? currentRes.value.targetLanguage;
    if (!TargetLanguageSchema.safeParse(language).success || (goalLanguage && language !== goalLanguage)) {
      return err(new BusinessError('E_INVALID_INPUT', '考试目标与所选语种不匹配。', 'VALIDATION'));
    }
    deps.db.transaction(tx => {
      const track = ensureLanguageProfile({ db: tx }, userId, language);
      const goal = input.studyGoal ?? StudyGoalSchema.parse(track.studyGoal);
      const changed = goal !== track.studyGoal;
      const score = input.examTargetScore === undefined ? (changed ? null : track.examTargetScore) : input.examTargetScore;
      const date = input.examDate === undefined ? (changed ? null : track.examDate) : input.examDate;
      if ((!isExamGoal(goal) && (score !== null || date !== null)) ||
          (score !== null && (goal === 'IELTS' ? score > 9 || !Number.isInteger(score * 2)
            : !Number.isInteger(score) || (goal.startsWith('JLPT_') && score > 180)))) {
        throw new BusinessError('E_INVALID_INPUT', '目标分数或日期不适用于所选目标。', 'VALIDATION');
      }
      const updated = tx.update(learnerLanguageProfiles).set({
        studyGoal: goal,
        conversationGoal: goal === 'DAILY_CONVERSATION' || (input.conversationGoal ?? track.conversationGoal),
        examTargetScore: score, examDate: date,
        learnerLevel: input.learnerLevel, overallLevel: input.overallLevel, overallProficiency: input.overallProficiency,
        dailyGoalQuizzes: input.dailyGoalQuizzes, dailyGoalCards: input.dailyGoalCards, dailyGoalNewWords: input.dailyGoalNewWords,
        wordLevelFilterJson: input.wordLevelFilter === undefined ? undefined
          : input.wordLevelFilter === null ? null : JSON.stringify([...new Set(input.wordLevelFilter)]),
        streakDays: input.streakDays, maxStreakDays: input.maxStreakDays, lastActiveDate: input.lastActiveDate,
        retentionRate: input.retentionRate, totalStudyMinutes: input.totalStudyMinutes,
        totalCardsReviewed: input.totalCardsReviewed, totalQuizzesAnswered: input.totalQuizzesAnswered,
        updatedAt: nowIso(),
      }).where(and(eq(learnerLanguageProfiles.userId, userId), eq(learnerLanguageProfiles.language, language))).returning().get();
      mirrorLanguageProfileToMain({ db: tx }, userId, language, updated, input.displayName);
    }, { behavior: 'immediate' });

    return deps.repo.getLearnerProfile(userId);
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'updateLearnerProfile',
        entityId: userId,
      })
    );
  }
}

/**
 * 获取学习者全景画像快照 (融合雷达技能、基础档案与每日任务进度)
 */
export async function getProfileSnapshot(
  deps: RepoDeps,
  userId: string,
  langOverride?: string
): Promise<Result<LearnerProfileSnapshot, BusinessError>> {
  try {
    const profileRes = await deps.repo.getLearnerProfile(userId, langOverride);
    if (!profileRes.ok) return profileRes;
    const profile = profileRes.value;

    const dailyTaskRes = await deps.repo.getDailyTaskProgress(userId, undefined, langOverride);
    const dailyTask = isOk(dailyTaskRes) ? dailyTaskRes.value : undefined;

    const language = langOverride
      ? normalizeTrackLanguage(langOverride)
      : normalizeTrackLanguage(profile?.targetLanguage);

    let rows = await deps.db
      .select()
      .from(skillMetrics)
      .where(and(eq(skillMetrics.userId, userId), eq(skillMetrics.language, language)));

    // 严禁跨语种回退：英语轨道空雷达应显示空态，不得混入日语 jp.* 指标

    const allMetrics: SkillMetric[] = rows.map((r) => ({
      id: r.skillId,
      dimension: coerceSkillDimension(r.dimension),
      name: r.name,
      proficiency: r.proficiency,
      totalAttempts: r.totalAttempts,
      correctAttempts: r.correctAttempts,
      consecutiveErrors: r.consecutiveErrors,
      status: coerceSkillStatus(r.status),
      lastPracticedAt: r.lastPracticedAt ?? undefined,
    }));

    const strengths = allMetrics.filter((m) => m.proficiency >= 0.8 && m.consecutiveErrors === 0);
    const weaknesses = allMetrics.filter(
      (m) => m.proficiency < 0.6 || m.consecutiveErrors >= 2 || m.status === 'WEAKNESS'
    );

    return ok({
      userId,
      profile,
      targetLanguage: profile?.targetLanguage ?? 'en',
      overallLevel: profile?.overallLevel ?? 'B1',
      strengths,
      weaknesses,
      allMetrics,
      dailyTask,
      updatedAt: nowIso(),
    });
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'getProfileSnapshot',
        entityId: userId,
      })
    );
  }
}

export async function saveSkillMetric(
  deps: RepoDeps,
  userId: string,
  metric: SkillMetric
): Promise<Result<void, BusinessError>> {
  try {
    writeSkillMetric(deps, userId, metric);
    return ok(undefined);
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'saveSkillMetric',
        entityId: metric.id,
      })
    );
  }
}

export function writeSkillMetric(deps: RepoDeps, userId: string, metric: SkillMetric): void {
  const existing = deps.db
    .select()
    .from(skillMetrics)
    .where(
      and(
        eq(skillMetrics.userId, userId),
        eq(skillMetrics.skillId, metric.id)
      )
    )
    .limit(1).all();

  if (existing.length > 0) {
    deps.db
      .update(skillMetrics)
      .set({
        language: inferLanguageFromSkillId(metric.id),
        dimension: metric.dimension,
        name: metric.name,
        proficiency: metric.proficiency,
        totalAttempts: metric.totalAttempts,
        correctAttempts: metric.correctAttempts,
        consecutiveErrors: metric.consecutiveErrors,
        status: metric.status,
        lastPracticedAt: metric.lastPracticedAt ?? null,
      })
      .where(
        and(
          eq(skillMetrics.userId, userId),
          eq(skillMetrics.skillId, metric.id)
        )
      ).run();
  } else {
    deps.db.insert(skillMetrics).values({
      userId,
      skillId: metric.id,
      language: inferLanguageFromSkillId(metric.id),
      dimension: metric.dimension,
      name: metric.name,
      proficiency: metric.proficiency,
      totalAttempts: metric.totalAttempts,
      correctAttempts: metric.correctAttempts,
      consecutiveErrors: metric.consecutiveErrors,
      status: metric.status,
      lastPracticedAt: metric.lastPracticedAt ?? null,
    }).run();
  }
}
