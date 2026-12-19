import { useEffect } from 'react';
import { useStudySessionStore, type NavigationTab } from '../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { resolveGuardTab, type TrackLanguage } from '../learning/learning-shell.js';
import { useDesktopProgress } from '../queries/language-profile.js';
import { usesLocalReview } from '../platform/local-review.js';
import { toast } from 'sonner';
import { useAutomaticUpdates } from './useAppUpdates.js';

export function useAppBootstrapEffects(
  track: TrackLanguage,
  activeTab: NavigationTab,
  setActiveTab: (tab: NavigationTab) => void
): void {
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
  const userId = useUserProfileStore(s => s.profile.userId);
  const progress = useDesktopProgress(userId, 'app');
  useEffect(() => {
    if (progress.error) toast.error(progress.error.message);
  }, [progress.error]);

  // 等 Zustand persist 水合后再拉远端，避免默认 en 抢先覆盖本地已存的韩语/日语轨道
  useEffect(() => {
    const run = () => {
      const owner = useUserProfileStore.getState().profile.userId;
      if (!usesLocalReview(owner)) void fetchProfile(owner);
    };
    if (useUserProfileStore.persist.hasHydrated()) {
      run();
      return;
    }
    return useUserProfileStore.persist.onFinishHydration(run);
  }, [fetchProfile]);

  useAutomaticUpdates();
}
