import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { createMigratedStorage } from './store-storage.js';
import type { LearnerProfile, DailyTaskProgress } from '@lexdistill/protocol';
import { logger } from '@lexdistill/shared';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { LearnerProfileSchema, studyGoalLanguage } from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { localProgress, localSaveProfile, usesLocalReview, type ProfileBaseline } from '../platform/local-review.js';

const getTodayDateString = () => new Date().toISOString().slice(0, 10);

const defaultProfile: LearnerProfile = {
  userId: DEFAULT_USER_ID,
  displayName: '极光学者',
  targetLanguage: 'en',
  studyGoal: 'CET6',
  learnerLevel: 'BEGINNER',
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
  updatedAt: new Date().toISOString(),
};

const defaultDailyTask: DailyTaskProgress = {
  userId: DEFAULT_USER_ID,
  activityDate: getTodayDateString(),
  language: 'en',
  quizzesCount: 0,
  dailyGoalQuizzes: 5,
  cardsReviewedCount: 0,
  dailyGoalCards: 10,
  listeningMinutes: 0,
  mistakesResolvedCount: 0,
  readingCount: 0,
  isGoalCompleted: false,
  streakDays: 0,
  intensityLevel: 0,
  isOvertimeBurst: false,
  completedAt: null,
};

export interface UserProfileState {
  profile: LearnerProfile;
  dailyTask: DailyTaskProgress;
  isProfileModalOpen: boolean;
  isLoading: boolean;
  profileLoaded: boolean;

  setProfileModalOpen: (open: boolean) => void;
  fetchProfile: (userId?: string) => Promise<void>;
  updateProfile: (updates: Partial<LearnerProfile>, baseline?: ProfileBaseline) => Promise<boolean>;

}

export const useUserProfileStore = create<UserProfileState>()(
  persist(
    (set, get) => ({
      profile: defaultProfile,
      dailyTask: defaultDailyTask,
      isProfileModalOpen: false,
      isLoading: false,
      profileLoaded: false,

      setProfileModalOpen: (open: boolean) => set({ isProfileModalOpen: open }),

      fetchProfile: async (userId = DEFAULT_USER_ID) => {
        set({ isLoading: true });
        try {
          if (usesLocalReview(userId)) {
            await refreshDesktopProgress();
            return;
          }
          const before = get().profile;
          const res = await fetch(`${GATEWAY_BASE_URL}/api/profile/${encodeURIComponent(userId)}`);
          if (!res.ok) return;
          const data = await res.json();
          const parsed = LearnerProfileSchema.safeParse(data.profile);
          if (!parsed.success || parsed.data.userId !== userId || get().profile !== before) return;
          const profile = parsed.data;
          set({ profileLoaded: true, profile, dailyTask: data.dailyTask?.language === profile.targetLanguage && data.dailyTask.userId === userId
            ? data.dailyTask : { ...defaultDailyTask, userId, language: profile.targetLanguage,
                dailyGoalCards: profile.dailyGoalCards, dailyGoalQuizzes: profile.dailyGoalQuizzes } });
        } catch (error) {
          logger.debug('[UserProfileStore] 学习档案读取失败', error);
        } finally {
          set({ isLoading: false });
        }
      },

      updateProfile: async (updates: Partial<LearnerProfile>, baseline?: ProfileBaseline) => {
        const current = get().profile;
        const implied = updates.studyGoal && studyGoalLanguage(updates.studyGoal);
        const language = updates.targetLanguage ?? implied ?? current.targetLanguage;
        if (implied && implied !== language) return false;
        if (baseline && baseline.active.userId !== current.userId) return false;
        if (usesLocalReview(current.userId)) {
          const base = baseline ?? {
            active: current,
            track: language === current.targetLanguage ? current : (await localProgress(language)).profile,
          };
          const saved = await localSaveProfile(base, { ...updates, targetLanguage: language });
          if (get().profile.userId !== current.userId) return false;
          latestRead++;
          set({ ...saved, profileLoaded: true });
          return true;
        }
        try {
          const res = await fetch(`${GATEWAY_BASE_URL}/api/profile/${encodeURIComponent(current.userId)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...updates, targetLanguage: language }),
          });
          if (!res.ok) return false;
          const result = LearnerProfileSchema.safeParse(await res.json());
          if (!result.success || result.data.userId !== current.userId || result.data.targetLanguage !== language) return false;
          const profile = result.data;
          if (updates.studyGoal && updates.studyGoal !== profile.studyGoal) return false;
          if (updates.learnerLevel && updates.learnerLevel !== profile.learnerLevel) return false;
          if (updates.conversationGoal !== undefined && updates.conversationGoal !== profile.conversationGoal) return false;
          const previous = get().dailyTask;
          set({ profile, dailyTask: {
            ...(previous.language === language && previous.userId === current.userId ? previous : defaultDailyTask),
            userId: current.userId, language, dailyGoalCards: profile.dailyGoalCards, dailyGoalQuizzes: profile.dailyGoalQuizzes,
          } });
          return true;
        } catch (e) {
          logger.debug('[UserProfileStore] 更新学习档案失败', e);
          return false;
        }
      },
    }),
    {
      name: 'lexdistill_user_profile',
      storage: createMigratedStorage(['study_studio_user_profile']),
      partialize: (state) => ({
        profile: state.profile,
        dailyTask: state.dailyTask,
      }),
    }
  )
);

// An older IPC response must not overwrite a saved track or a newer refresh.
let latestRead = 0;
export async function refreshDesktopProgress(signal?: AbortSignal) {
  const before = useUserProfileStore.getState().profile;
  const request = ++latestRead;
  const data = await localProgress();
  if (!signal?.aborted && request === latestRead && before.userId === DEFAULT_USER_ID &&
      useUserProfileStore.getState().profile === before) {
    useUserProfileStore.setState({ ...data, profileLoaded: true });
  }
  return data;
}
