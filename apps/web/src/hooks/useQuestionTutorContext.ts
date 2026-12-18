import { useEffect, useRef } from 'react';
import { matchesTutorScope } from '../stores/tutor-context.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';

export function useQuestionTutorContext() {
  const ctx = useStudySessionStore(s => s.tutorContext);
  const profile = useUserProfileStore(s => s.profile);
  const loaded = useUserProfileStore(s => s.profileLoaded);
  const restored = useRef(false);
  const matches = ctx && matchesTutorScope(ctx, profile);

  useEffect(() => {
    const restore = () => {
      const prefs = usePreferencesStore.getState();
      const session = useStudySessionStore.getState();
      if (restored.current || session.isTutorOpen) {
        restored.current = true;
        return;
      }
      if (prefs.tutorDrawerOpen) {
        if (!loaded) return;
        const saved = prefs.tutorContextSnapshot;
        if (saved && (!saved.tab || saved.tab === session.activeTab) && matchesTutorScope(saved, useUserProfileStore.getState().profile)) {
          session.openTutor(saved);
        } else {
          prefs.setTutorDrawerOpen(false);
        }
      } else if (prefs.coachPanelOpen) {
        session.openTutor(null);
      }
      restored.current = true;
    };
    if (usePreferencesStore.persist.hasHydrated()) restore();
    else return usePreferencesStore.persist.onFinishHydration(restore);
  }, [loaded]);

  useEffect(() => {
    if (!ctx || matches) return;
    const session = useStudySessionStore.getState();
    if (session.tutorContext !== ctx) return;
    session.closePanel('question');
    useStudySessionStore.setState({ tutorContext: null });
  }, [ctx, matches]);

  // 在渲染阶段阻断旧题，避免抽屉的 effect 以新语种重新发送。
  return matches ? ctx : null;
}

/** Leaving the exercise also releases its live stream, including a pending permission. */
export function useTutorQuestionBoundary(id: string | undefined) {
  useEffect(() => {
    if (!id) return;
    return () => {
      const session = useStudySessionStore.getState();
      if (session.tutorContext?.id !== id) return;
      session.closePanel('question');
      useStudySessionStore.setState({ tutorContext: null });
      usePreferencesStore.getState().setTutorContextSnapshot(null);
    };
  }, [id]);
}
