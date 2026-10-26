import { useEffect } from 'react';
import { toast } from 'sonner';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useStudySessionStore, type NavigationTab } from '../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { resolveGuardTab, type TrackLanguage } from '../learning/learning-shell.js';
import { checkForAppUpdate, logUpdaterFailure } from '../platform/app-updater.js';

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

  // 桌面端启动时静默检查 GitHub Releases；仅提示用户确认，不自动打断学习。
  // updater 只替换应用包，不会覆盖学习库与 Zustand 本地配置。
  useEffect(() => {
    let active = true;
    void checkForAppUpdate()
      .then((update) => {
        if (!active || !update) return;
        toast(`LexDistill ${update.version} 已可用`, {
          description: update.notes || '包含稳定性改进与学习体验优化。',
          duration: 12_000,
          action: {
            label: '立即更新',
            onClick: () => {
              void update.install().catch(logUpdaterFailure);
            },
          },
        });
      })
      .catch(logUpdaterFailure);
    return () => {
      active = false;
    };
  }, []);
}
