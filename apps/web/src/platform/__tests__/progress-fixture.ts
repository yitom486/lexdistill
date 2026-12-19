import type { DailyTaskProgress, LearnerProfile, TargetLanguageCode } from '@lexdistill/protocol';

export function progressFixture(language: TargetLanguageCode, cardsReviewedCount = 0) {
  const userId = 'student_web_01';
  const updatedAt = new Date().toISOString();
  const goals = { dailyGoalQuizzes: 5, dailyGoalCards: language === 'ja' ? 8 : 10, streakDays: 3 };
  const profile: LearnerProfile = {
    userId, targetLanguage: language, displayName: '雪',
    conversationGoal: false, examDate: null, examTargetScore: null,
    studyGoal: language === 'ja' ? 'JLPT_N3' : language === 'ko' ? 'TOPIK_I' : 'CET6',
    learnerLevel: 'NOVICE', overallLevel: '待评测', overallProficiency: 0,
    maxStreakDays: 5, lastActiveDate: null, retentionRate: 1,
    dailyGoalNewWords: 10, wordLevelFilter: null, totalStudyMinutes: 0,
    totalCardsReviewed: cardsReviewedCount, totalQuizzesAnswered: 0, updatedAt, ...goals,
  };
  const dailyTask: DailyTaskProgress = {
    userId, language, activityDate: updatedAt.slice(0, 10), cardsReviewedCount,
    quizzesCount: 2, listeningMinutes: 0, mistakesResolvedCount: 0, readingCount: 0,
    isGoalCompleted: false, intensityLevel: 1, isOvertimeBurst: false, completedAt: null, ...goals,
  };
  return { profile, dailyTask };
}
