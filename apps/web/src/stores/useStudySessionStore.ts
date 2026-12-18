import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { GeneratedQuestion } from '@lexdistill/protocol';
import type { DailyPlanStepKind, DailyPlanStepTemplate, DailyPlanNavigateTarget } from '@lexdistill/learner-core';
import { useUserProfileStore } from './useUserProfileStore.js';
import type { AiTutorContext, TutorSnapshot } from './tutor-context.js';
import { usePreferencesStore } from './usePreferencesStore.js';

export type NavigationTab =
  | 'TODAY'
  | 'PRACTICE_PLAN'
  | 'QUIZ'
  | 'GENERATION'
  | 'ASSESSMENT'
  | 'CARDS'
  | 'KANA'
  | 'HANGUL'
  | 'TEXTBOOK'
  | 'READING'
  | 'WRITING'
  | 'SHADOWING'
  | 'PITCH'
  | 'MISTAKES'
  | 'RADAR'
  | 'STATS'
  | 'SETTINGS';

export interface PlanIntent {
  stepId: string;
  kind: DailyPlanStepKind;
  title: string;
  skillId?: string | undefined;
  skillName?: string | undefined;
  courseUnitId?: string | undefined;
  navigateTo?: DailyPlanNavigateTarget | undefined;
}

export type TutorSurface = 'free' | 'question';

export interface PresentedQuizPackage {
  surface: 'quiz' | 'cards' | 'kana_drill' | 'hangul_drill' | 'reading_quiz' | 'writing';
  layout?: 'SPLIT_PASSAGE_QUESTIONS' | 'SINGLE_COLUMN' | undefined;
  collectionId?: string | undefined;
  questions: GeneratedQuestion[];
  stepIndex: number;
  passageId?: string | undefined;
  presentedAt: string;
}

export interface StudySessionState {
  activeTab: NavigationTab;
  /** 只在从今日学习进入原写作入口时使用，不跨页面或重启保留。 */
  writingResume: string | null;
  assessmentPosition: { userId: string; language: string; id: string | null; ordinal: number } | null;
  isCommandOpen: boolean;
  cardFilter: 'ALL' | 'VOCAB' | 'GRAMMAR' | 'CONFUSION';
  workbenchTab: 'study' | 'review' | 'library' | 'dictionary' | 'queue';
  questionIndex: number;
  reviewCardIndex: number;
  reviewCardFlipped: boolean;
  isTutorOpen: boolean;
  /** free=自由教练；question=题目追问抽屉 */
  tutorSurface: TutorSurface;
  tutorContext: TutorSnapshot | null;
  readingQuote: { userId: string; language: string; title: string; text: string } | null;
  clearReadingQuote: () => void;
  /** Agent ui.present 灌入的临时题包（优先于静态/RPC 队列展示） */
  presentedQuiz: PresentedQuizPackage | null;
  /** 从今日计划点入某个模块时的引导意图 */
  planIntent: PlanIntent | null;

  setActiveTab: (tab: NavigationTab) => void;
  setIsCommandOpen: (open: boolean) => void;
  toggleCommandOpen: () => void;
  setCardFilter: (filter: 'ALL' | 'VOCAB' | 'GRAMMAR' | 'CONFUSION') => void;
  setWorkbenchTab: (tab: 'study' | 'review' | 'library' | 'dictionary' | 'queue') => void;
  setQuestionIndex: (index: number) => void;
  setReviewCardIndex: (index: number) => void;
  setReviewCardFlipped: (flipped: boolean) => void;
  resetReviewCardState: () => void;
  openTutor: (ctx?: AiTutorContext | null) => void;
  closeTutor: () => void;
  closePanel: (surface: TutorSurface) => void;
  presentQuiz: (pkg: Omit<PresentedQuizPackage, 'presentedAt'> & { presentedAt?: string }) => void;
  clearPresentedQuiz: () => void;
  setPlanIntent: (intent: PlanIntent | null) => void;
  startPlanStep: (step: DailyPlanStepTemplate) => void;
  applyUiNavigate: (target: string, openTutor?: boolean) => void;
}

const TAB_SET = new Set<string>([
  'TODAY',
  'PRACTICE_PLAN',
  'QUIZ',
  'GENERATION',
  'ASSESSMENT',
  'CARDS',
  'KANA',
  'HANGUL',
  'TEXTBOOK',
  'READING',
  'WRITING',
  'SHADOWING',
  'PITCH',
  'MISTAKES',
  'RADAR',
  'STATS',
  'SETTINGS',
]);

function snapshotTutorContext(ctx: AiTutorContext): TutorSnapshot {
  const { userId, targetLanguage } = useUserProfileStore.getState().profile;
  return {
    scope: { userId, language: targetLanguage },
    tab: useStudySessionStore.getState().activeTab,
    id: ctx.id, questionType: ctx.questionType, prompt: ctx.prompt,
    options: ctx.options?.map(({ key, text }) => ({ key, text })),
    chunks: ctx.chunks?.slice(), passage: ctx.passage,
    questionText: ctx.questionText,
    ...(ctx.userAnswer !== undefined ? { userAnswer: ctx.userAnswer } : {}),
    correctAnswer: ctx.correctAnswer,
    skillTag: ctx.skillTag,
    explanation: ctx.explanation,
  };
}

export const useStudySessionStore = create<StudySessionState>()(
  persist(
    (set, get) => ({
  activeTab: 'TODAY',
  assessmentPosition: null,
  writingResume: null,
  isCommandOpen: false,
  cardFilter: 'ALL',
  workbenchTab: 'study',
  questionIndex: 0,
  reviewCardIndex: 0,
  reviewCardFlipped: false,
  isTutorOpen: false,
  tutorSurface: 'free',
  tutorContext: null,
  readingQuote: null,
  clearReadingQuote: () => { if (get().readingQuote) set({ readingQuote: null }); },
  presentedQuiz: null,
  planIntent: null,

  setActiveTab: (activeTab) => set((state) => ({
    activeTab,
    writingResume: null,
    planIntent: state.planIntent?.navigateTo === activeTab ? state.planIntent : null,
  })),
  setIsCommandOpen: (isCommandOpen) => set({ isCommandOpen }),
  toggleCommandOpen: () => set((state) => ({ isCommandOpen: !state.isCommandOpen })),
  setCardFilter: (cardFilter) => set({ cardFilter }),
  setWorkbenchTab: (workbenchTab) => set({ workbenchTab }),
  setQuestionIndex: (questionIndex) => set({ questionIndex }),
  setReviewCardIndex: (reviewCardIndex) => set({ reviewCardIndex }),
  setReviewCardFlipped: (reviewCardFlipped) => set({ reviewCardFlipped }),
  resetReviewCardState: () => set({ reviewCardIndex: 0, reviewCardFlipped: false }),
  openTutor: (tutorContext = null) => {
    const prefs = usePreferencesStore.getState();
    const ctx = tutorContext && snapshotTutorContext(tutorContext);
    if (ctx) {
      if (prefs.coachPanelOpen && typeof window !== 'undefined' && window.matchMedia?.('(width < 64rem)').matches) {
        prefs.setCoachPanelOpen(false);
      }
      set({ isTutorOpen: true, tutorSurface: 'question', tutorContext: ctx, readingQuote: null });
      prefs.setTutorContextSnapshot(ctx);
      prefs.setTutorDrawerOpen(true);
      return;
    }
    // 两个面板可以同时打开，记录最近一次操作的面板供快捷键使用。
    set({ isTutorOpen: true, tutorSurface: 'free' });
    prefs.setCoachPanelOpen(true);
  },
  closeTutor: () => get().closePanel(get().tutorSurface),
  closePanel: (surface) => {
    const prefs = usePreferencesStore.getState();
    if (surface === 'question') {
      prefs.setTutorDrawerOpen(false);
      set({ isTutorOpen: prefs.coachPanelOpen, tutorSurface: 'free' });
    } else {
      prefs.setCoachPanelOpen(false);
      set({ isTutorOpen: prefs.tutorDrawerOpen, tutorSurface: 'question', readingQuote: null });
    }
  },
  presentQuiz: (pkg) =>
    set({
      writingResume: null,
      presentedQuiz: {
        ...pkg,
        presentedAt: pkg.presentedAt ?? new Date().toISOString(),
        stepIndex: pkg.stepIndex ?? 0,
      },
      questionIndex: pkg.stepIndex ?? 0,
      activeTab:
        pkg.surface === 'reading_quiz'
          ? 'READING'
          : pkg.surface === 'writing'
            ? 'WRITING'
            : pkg.surface === 'kana_drill'
              ? 'KANA'
              : pkg.surface === 'hangul_drill'
                ? 'HANGUL'
                : 'QUIZ',
    }),
  clearPresentedQuiz: () => set({ presentedQuiz: null }),
  setPlanIntent: (planIntent) => set({ planIntent }),
  startPlanStep: (step) => set({
    activeTab: step.navigateTo,
    writingResume: null,
    planIntent: { stepId: step.id, kind: step.kind, title: step.title,
      skillId: step.skillId, skillName: step.skillName, courseUnitId: step.courseUnitId,
      navigateTo: step.navigateTo },
    presentedQuiz: null,
    questionIndex: 0,
    reviewCardIndex: 0,
    reviewCardFlipped: false,
    ...(step.kind === 'NEW_WORDS' ? { cardFilter: 'VOCAB' as const, workbenchTab: 'study' as const } : {}),
    ...(step.kind === 'CARDS' ? { cardFilter: 'ALL' as const, workbenchTab: 'review' as const } : {}),
  }),
  applyUiNavigate: (target, openTutorFlag) => {
    if (target === 'TUTOR' || openTutorFlag) {
      get().openTutor(null);
      return;
    }
    if (TAB_SET.has(target)) {
      get().setActiveTab(target as NavigationTab);
    }
  },
    }),
    {
      name: 'lexdistill_session',
      storage: createJSONStorage(() => ({
        getItem: (name: string) => {
          try {
            const current = sessionStorage.getItem(name);
            if (current !== null) return current;
            return sessionStorage.getItem('lingua_studio_session');
          } catch {
            return null;
          }
        },
        setItem: (name: string, val: string) => {
          try {
            sessionStorage.setItem(name, val);
          } catch {}
        },
        removeItem: (name: string) => {
          try {
            sessionStorage.removeItem(name);
          } catch {}
        },
      })),
      partialize: (state) => ({
        activeTab: state.activeTab,
        assessmentPosition: state.assessmentPosition,
        cardFilter: state.cardFilter,
        workbenchTab: state.workbenchTab,
        questionIndex: state.questionIndex,
        reviewCardIndex: state.reviewCardIndex,
        reviewCardFlipped: state.reviewCardFlipped,
      }),
    }
  )
);
