import { useQuestionTutorContext } from './hooks/useQuestionTutorContext.js';
import React, { useState, useRef } from 'react';
import { MotionConfig } from 'framer-motion';
import { readCssDurationSeconds } from './lib/css-tokens.js';
import { useMotionPreference } from './hooks/useMotionPreference.js';
import { Toaster } from 'sonner';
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
  const coachPanelOpen = usePreferencesStore((s) => s.coachPanelOpen);
  const coachThreadId = usePreferencesStore((s) => s.coachThreadId);
  const shell = useLearningShell();
  const activeTab = useStudySessionStore((s) => s.activeTab);
  const setActiveTab = useStudySessionStore((s) => s.setActiveTab);
  const isCommandOpen = useStudySessionStore((s) => s.isCommandOpen);
  const setIsCommandOpen = useStudySessionStore((s) => s.setIsCommandOpen);
  const questionOpen = usePreferencesStore(s => s.tutorDrawerOpen);
  const tutorContext = useQuestionTutorContext();
  const closePanel = useStudySessionStore((s) => s.closePanel);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useAppBootstrapEffects(shell.track, activeTab, setActiveTab);

  const profileUserId = useUserProfileStore((s) => s.profile.userId || 'student_web_01');

  usePipelineJobSubscription(profileUserId);
  const panel = useAppPanelResize();

  const cardsQuery = useCardsQuery();
  const mistakesQuery = useMistakesQuery();
  const metricsQuery = useLearnerProfileQuery();
  const addCards = useAddCardsMutation();
  const startLessonQuiz = useStartLessonQuiz();

  const unresolvedMistakesCount = mistakesQuery.data?.filter(m => !m.isResolved).length;
  const commandActions = useCommandActions(unresolvedMistakesCount);

  const freeCoachVisible = coachPanelOpen;
  const freeCoachEverOpened = useRef(false);
  if (freeCoachVisible) freeCoachEverOpened.current = true;
  // 关闭仅隐藏；有 thread / 曾打开偏好时 keep-alive，避免丢本地气泡与断会话感知
  const freeCoachMounted =
    freeCoachEverOpened.current || coachPanelOpen || Boolean(coachThreadId);
  const freeCoachPanelRef = useTutorPanelFocus(freeCoachVisible, freeCoachMounted, true);

  const questionTutorVisible =
    questionOpen && Boolean(tutorContext) && (!tutorContext?.tab || tutorContext.tab === activeTab);
  const dockWidth = freeCoachVisible ? panel.coach.width : 0;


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

      <CommandPalette
        isOpen={isCommandOpen}
        onClose={() => setIsCommandOpen(false)}
        actions={commandActions}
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
            'fixed inset-y-0 right-0 top-14 z-40 flex max-w-full bg-surface shadow-xl outline-none sm:top-15 lg:shadow-none',
            !freeCoachVisible && 'invisible pointer-events-none'
          )}
          style={{
            display: freeCoachVisible ? 'flex' : 'none',
            width: panel.coach.width,
          }}
          aria-hidden={!freeCoachVisible}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整导师面板宽度"
            tabIndex={freeCoachVisible ? 0 : -1}
            {...panel.coach.handle}
            className="absolute inset-y-0 left-0 z-10 w-1.5 touch-none cursor-ew-resize border-l border-line hover:bg-selection focus-visible:bg-action"
          />
          <div className="min-w-0 flex-1 overflow-hidden">
            <AgentChatPanel className="h-full" visible={freeCoachVisible} onClose={() => closePanel('free')} />
          </div>
        </div>
      ) : null}

      <AppSidebar
        mobileOpen={mobileNavOpen}
        onMobileOpenChange={setMobileNavOpen}
      />

      <div className="flex-1 min-w-0 min-h-0 flex flex-col relative z-10">
        <AppHeader onOpenMobileNav={() => setMobileNavOpen(true)} />

        <div className="@container/study flex min-h-0 flex-1 flex-col lg:pr-[var(--tutor-dock)]"
          style={{ '--tutor-dock': dockWidth + 'px' } as React.CSSProperties}>
          <div className="flex min-h-0 flex-1 flex-col @min-[54rem]/study:flex-row">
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
          {tutorContext && <AiTutorDrawer
            isOpen={questionTutorVisible}
            onClose={() => closePanel('question')}
            context={tutorContext}
            resize={panel.tutor}
          />}
          </div>
        </div>
        <OnboardingDialog />
        <LessonDialog />
        <GlobalPipelineTaskWidget />
      </div>
    </div>
    </MotionConfig>
  );
}
