import { useEffect } from 'react';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useStudySessionStore, type NavigationTab } from '../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { resolveGuardTab, type TrackLanguage } from '../learning/learning-shell.js';
import { useAutomaticUpdates } from './useAppUpdates.js';

export function useAppBootstrapEffects(
  track: TrackLanguage,
  activeTab: NavigationTab,
  setActiveTab: (tab: NavigationTab) => void
): void {
  // 偏好水合后：恢复自由教练 / 题目导师显隐
  useEffect(() => {
    const restore = () => {
      const prefs = usePreferencesStore.getState();
      if (prefs.tutorDrawerOpen && prefs.tutorContextSnapshot) {
        useStudySessionStore.getState().openTutor(prefs.tutorContextSnapshot);
        return;
      }
      if (prefs.coachPanelOpen) {
        useStudySessionStore.getState().openTutor(null);
      }
    };
    if (usePreferencesStore.persist.hasHydrated()) {
      restore();
      return;
    }
    return usePreferencesStore.persist.onFinishHydration(restore);
  }, []);

  // Tab 路由守卫：目标语种切换后当前活跃 Tab 若不合法，按模块语境降级（KANA/HANGUL→QUIZ、WRITING→READING 等）
  useEffect(() => {
    const guarded = resolveGuardTab(track, activeTab);
    if (guarded !== activeTab) {
      setActiveTab(guarded);
    }
  }, [activeTab, track, setActiveTab]);

  // 切轨道时清空 Agent 灌入的临时题包，避免 EN 题包压住 KO Query 结果
  useEffect(() => {
    useStudySessionStore.getState().clearPresentedQuiz();
    useStudySessionStore.getState().setQuestionIndex(0);
    useStudySessionStore.getState().resetReviewCardState();
  }, [track]);

  const fetchProfile = useUserProfileStore((s) => s.fetchProfile);

  // 等 Zustand persist 水合后再拉远端，避免默认 en 抢先覆盖本地已存的韩语/日语轨道
  useEffect(() => {
    const run = () => {
      void fetchProfile();
    };
    if (useUserProfileStore.persist.hasHydrated()) {
      run();
      return;
    }
    return useUserProfileStore.persist.onFinishHydration(run);
  }, [fetchProfile]);

  useAutomaticUpdates();
}
