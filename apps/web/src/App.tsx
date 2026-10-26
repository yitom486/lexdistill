import React, { useState, useRef } from 'react';
import { MotionConfig } from 'framer-motion';
import { readCssDurationSeconds } from './lib/css-tokens.js';
import { useMotionPreference } from './hooks/useMotionPreference.js';
import { Toaster } from 'sonner';
import { DotPattern } from './components/magicui/index.js';
import { CommandPalette } from './components/CommandPalette.js';
import { AiTutorDrawer } from './components/AiTutorDrawer.js';
import { useTutorPanelFocus } from './components/ai-tutor/useTutorPanelFocus.js';
import { OnboardingDialog } from './components/OnboardingDialog.js';
import { LessonDialog } from './components/LessonDialog.js';
import { SelectionLookupPopup } from './components/SelectionLookupPopup.js';
import { AgentChatPanel } from './components/AgentChatPanel.js';
import { AppHeader } from './components/AppHeader.js';
import { DesktopWindowChrome } from './components/DesktopWindowChrome.js';
import { AppSidebar } from './components/AppSidebar.js';
import { AppWorkbench } from './components/AppWorkbench.js';
import { useEnsureGateway } from './hooks/useAgentGateway.js';
import { useLearningShell } from './hooks/useLearningShell.js';
import { useCommandActions, useStartLessonQuiz } from './hooks/useCommandActions.js';
import { usePreferencesStore } from './stores/usePreferencesStore.js';
import { useStudySessionStore } from './stores/useStudySessionStore.js';
import { useUserProfileStore } from './stores/useUserProfileStore.js';
import { useCardsQuery, useMistakesQuery, useAddCardsMutation } from './queries/cards-mistakes-questions.js';
import { useLearnerProfileQuery } from './queries/profile-plan-analysis.js';
import { cn } from './lib/utils.js';
import { usePipelineJobSubscription } from './queries/pipeline-jobs.js';
import { GlobalPipelineTaskWidget } from './components/pipeline/GlobalPipelineTaskWidget.js';
import { useAppBootstrapEffects } from './hooks/useAppBootstrapEffects.js';
import { useAppPanelResize } from './hooks/useAppPanelResize.js';

export function App() {
  const reducedMotion = useMotionPreference();
  useEnsureGateway();
  usePipelineJobSubscription();
  const coachPanelOpen = usePreferencesStore((s) => s.coachPanelOpen);
  const coachThreadId = usePreferencesStore((s) => s.coachThreadId);
  const tutorDrawerOpen = usePreferencesStore((s) => s.tutorDrawerOpen);
  const tutorContextSnapshot = usePreferencesStore((s) => s.tutorContextSnapshot);
  const shell = useLearningShell();
  const activeTab = useStudySessionStore((s) => s.activeTab);
  const setActiveTab = useStudySessionStore((s) => s.setActiveTab);
  const isCommandOpen = useStudySessionStore((s) => s.isCommandOpen);
  const setIsCommandOpen = useStudySessionStore((s) => s.setIsCommandOpen);
  const isTutorOpen = useStudySessionStore((s) => s.isTutorOpen);
  const tutorSurface = useStudySessionStore((s) => s.tutorSurface);
  const tutorContext = useStudySessionStore((s) => s.tutorContext);
  const closeTutor = useStudySessionStore((s) => s.closeTutor);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useAppBootstrapEffects(shell.track, activeTab, setActiveTab);

  const profileUserId = useUserProfileStore((s) => s.profile.userId || 'student_web_01');

  const panel = useAppPanelResize();

  const cardsQuery = useCardsQuery();
  const mistakesQuery = useMistakesQuery();
  const metricsQuery = useLearnerProfileQuery();
  const mistakes = mistakesQuery.data ?? [];
  const addCards = useAddCardsMutation();
  const startLessonQuiz = useStartLessonQuiz();

  const unresolvedMistakesCount = mistakes.filter((m) => !m.isResolved).length;
  const commandActions = useCommandActions(unresolvedMistakesCount);

  const freeCoachVisible = isTutorOpen && tutorSurface === 'free';
  const freeCoachEverOpened = useRef(false);
  if (freeCoachVisible) freeCoachEverOpened.current = true;
  // 关闭仅隐藏；有 thread / 曾打开偏好时 keep-alive，避免丢本地气泡与断会话感知
  const freeCoachMounted =
    freeCoachEverOpened.current || coachPanelOpen || Boolean(coachThreadId);
  const freeCoachPanelRef = useTutorPanelFocus(freeCoachVisible, freeCoachMounted, true);

  const questionTutorVisible =
    isTutorOpen && tutorSurface === 'question' && Boolean(tutorContext);
  const questionTutorContext = tutorContext ?? tutorContextSnapshot;
  const questionTutorMounted =
    questionTutorVisible ||
    tutorDrawerOpen ||
    Boolean(tutorContext) ||
    Boolean(tutorContextSnapshot);

  return (
    // R10：跟随系统“减少动态效果”设置；全部 framer 位移/弹簧动效在 reduce 下
    // 直接到达终态，业务交互（焦点、按键、提交锁、回执）不受影响。
    <MotionConfig reducedMotion={reducedMotion ? 'always' : 'never'} transition={reducedMotion ? { duration: readCssDurationSeconds('--motion-reduced-duration') } : {}}>
    <div
      className="h-[100dvh] bg-paper text-ink-deep transition-colors flex font-sans relative overflow-hidden"
    >
      <Toaster position="top-center" richColors />
      <DesktopWindowChrome />
      <SelectionLookupPopup />
      <DotPattern
        width={26}
        height={26}
        cx={1.5}
        cy={1.5}
        cr={1}
        className="opacity-45 dark:opacity-15"
      />

      <CommandPalette
        isOpen={isCommandOpen}
        onClose={() => setIsCommandOpen(false)}
        actions={commandActions}
      />
      <AiTutorDrawer
        isOpen={questionTutorVisible}
        mounted={questionTutorMounted}
        onClose={closeTutor}
        context={questionTutorContext}
        widthPx={panel.tutorPanelWidthPx}
        onResizePointerDown={panel.onTutorResizePointerDown}
        onResizePointerMove={panel.onTutorResizePointerMove}
        onResizePointerUp={panel.onTutorResizePointerUp}
      />

      {/* 自由教练：关闭=隐藏不卸载；宽度可拖；Gateway 不断连 */}
      {freeCoachMounted ? (
        <div
          ref={freeCoachPanelRef}
          role="dialog"
          aria-label="学习导师"
          tabIndex={-1}
          inert={!freeCoachVisible}
          className={cn(
            'fixed top-16 sm:top-17 bottom-3 right-3 z-50 flex shadow-2xl outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
            !freeCoachVisible && 'invisible pointer-events-none'
          )}
          style={{
            display: freeCoachVisible ? 'flex' : 'none',
            width: `min(100vw - 1.5rem, ${panel.coachPanelWidthPx}px)`,
          }}
          aria-hidden={!freeCoachVisible}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整导师面板宽度"
            tabIndex={freeCoachVisible ? 0 : -1}
            className="w-1.5 shrink-0 cursor-ew-resize rounded-l-xl bg-veil-stone-800o40 hover:bg-tone-sky-500o40 active:bg-wash-sky-500o60"
            onPointerDown={panel.onCoachResizePointerDown}
            onPointerMove={panel.onCoachResizePointerMove}
            onPointerUp={panel.onCoachResizePointerUp}
            onPointerCancel={panel.onCoachResizePointerUp}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                panel.setCoachPanelWidthPx(panel.coachPanelWidthPx + 24);
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                panel.setCoachPanelWidthPx(panel.coachPanelWidthPx - 24);
              }
            }}
          />
          <div className="min-w-0 flex-1 overflow-hidden rounded-r-xl">
            <AgentChatPanel className="h-full" visible={freeCoachVisible} onClose={closeTutor} />
          </div>
        </div>
      ) : null}

      <AppSidebar
        mobileOpen={mobileNavOpen}
        onMobileOpenChange={setMobileNavOpen}
      />

      <div className="flex-1 min-w-0 min-h-0 flex flex-col relative z-10">
        <AppHeader onOpenMobileNav={() => setMobileNavOpen(true)} />

        <AppWorkbench
          activeTab={activeTab}
          shell={shell}
          profileUserId={profileUserId}
          cardsQuery={cardsQuery}
          mistakesQuery={mistakesQuery}
          metricsQuery={metricsQuery}
          addCards={addCards}
          startLessonQuiz={startLessonQuiz}
        />
        <OnboardingDialog />
        <LessonDialog />
        <GlobalPipelineTaskWidget />
      </div>
    </div>
    </MotionConfig>
  );
}
