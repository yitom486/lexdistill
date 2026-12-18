import React, { Suspense, lazy } from 'react';
import { motion } from 'framer-motion';
import { readCssDurationSeconds } from '../lib/css-tokens.js';
import { ErrorBoundary } from './common/ErrorBoundary.js';
import { SystemSettingsPage } from './SystemSettingsPage.js';
import { TodayPlanWorkbench } from './TodayPlanWorkbench.js';
import { AdaptiveQuizWorkbench } from './AdaptiveQuizWorkbench.js';
import { FsrsCardWorkbench } from './FsrsCardWorkbench.js';
import { CardDraftWorkbench } from './CardDraftWorkbench.js';
import { LearnerRadarDashboard } from './LearnerRadarDashboard.js';
import { sound } from '../utils/audio.js';
import { useStartLessonQuiz } from '../hooks/useCommandActions.js';
import { useStudySessionStore, type NavigationTab } from '../stores/useStudySessionStore.js';
import { useCardsQuery, useMistakesQuery, useAddCardsMutation, vocabToStudyCard } from '../queries/cards-mistakes-questions.js';
import { useLearnerProfileQuery } from '../queries/profile-plan-analysis.js';
import type { LearningShellConfig } from '../learning/learning-shell.js';

const PracticePlanPanel = lazy(() =>
  import('./practice/PracticePlanPanel.js').then((m) => ({ default: m.PracticePlanPanel }))
);
const ReadingComprehensionWorkbench = lazy(() =>
  import('./ReadingComprehensionWorkbench.js').then((m) => ({
    default: m.ReadingComprehensionWorkbench,
  }))
);
const WritingStudioWorkbench = lazy(() =>
  import('./WritingStudioWorkbench.js').then((m) => ({ default: m.WritingStudioWorkbench }))
);
const TextbookCurriculum = lazy(() =>
  import('./TextbookCurriculum.js').then((m) => ({ default: m.TextbookCurriculum }))
);
const ListeningShadowingWorkbench = lazy(() =>
  import('./ListeningShadowingWorkbench.js').then((m) => ({
    default: m.ListeningShadowingWorkbench,
  }))
);
const PitchAccentCoach = lazy(() =>
  import('./PitchAccentCoach.js').then((m) => ({ default: m.PitchAccentCoach }))
);
const KanaStudioWorkbench = lazy(() =>
  import('./KanaStudioWorkbench.js').then((m) => ({ default: m.KanaStudioWorkbench }))
);
const HangulStudioWorkbench = lazy(() =>
  import('./HangulStudioWorkbench.js').then((m) => ({ default: m.HangulStudioWorkbench }))
);
const MistakeSprintWorkbench = lazy(() =>
  import('./MistakeSprintWorkbench.js').then((m) => ({ default: m.MistakeSprintWorkbench }))
);
const AssessmentWorkbench = lazy(() =>
  import('./assessment/AssessmentWorkbench.js').then(m => ({ default: m.AssessmentWorkbench }))
);
const GenerationWorkbench = lazy(() =>
  import('./generation/GenerationWorkbench.js').then((m) => ({ default: m.GenerationWorkbench }))
);

type CardsQuery = ReturnType<typeof useCardsQuery>;
type MistakesQuery = ReturnType<typeof useMistakesQuery>;
type MetricsQuery = ReturnType<typeof useLearnerProfileQuery>;
type AddCardsMutation = ReturnType<typeof useAddCardsMutation>;
type StartLessonQuiz = ReturnType<typeof useStartLessonQuiz>;

interface AppWorkbenchProps {
  activeTab: NavigationTab;
  shell: LearningShellConfig;
  profileUserId: string;
  cardsQuery: CardsQuery;
  mistakesQuery: MistakesQuery;
  metricsQuery: MetricsQuery;
  addCards: AddCardsMutation;
  startLessonQuiz: StartLessonQuiz;
}

export function AppWorkbench({
  activeTab,
  shell,
  profileUserId,
  cardsQuery,
  mistakesQuery,
  metricsQuery,
  addCards,
  startLessonQuiz,
}: AppWorkbenchProps) {
  const openTutor = useStudySessionStore((s) => s.openTutor);
  const panelEnterDuration = readCssDurationSeconds('--motion-layout-enter-duration');

  return (
        <main className="@container/work flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain">
          <div className="w-full max-w-6xl mx-auto px-4 py-5 @min-[42rem]/work:px-6 @min-[58rem]/work:px-8 @min-[58rem]/work:py-7 flex flex-col gap-5">
          {activeTab !== 'SETTINGS' && shell.copy.interimBanner && (
            <div
              role="status"
              className="rounded-xl border border-tone-amber-500o25 bg-wash-amber-500o10 px-3.5 py-2.5 text-xs text-ink-amber-950o90-amber-100o90"
            >
              {shell.copy.interimBanner}
            </div>
          )}
          <ErrorBoundary
            key={`${shell.track}-${activeTab}`}
            variant="embedded"
            title="当前工作区遇到临时渲染异常"
            message="此模块由于外部数据或音频上下文发生了临时异常。您的个人学情资产已安全持久化，可点击下方按钮重新加载。"
          >
            <Suspense
              fallback={
                <div className="rounded-xl border p-8 text-center text-sm text-muted-foreground">
                  工作台加载中…
                </div>
              }
            >
            {activeTab === 'TODAY' && <TodayPlanWorkbench key={shell.track} />}
            {activeTab === 'SETTINGS' && <SystemSettingsPage />}

            {activeTab === 'PRACTICE_PLAN' && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: panelEnterDuration }}
              >
                <PracticePlanPanel
                  key={shell.track}
                  userId={profileUserId}
                  language={shell.track}
                />
              </motion.div>
            )}

            {activeTab === 'QUIZ' && (
              <AdaptiveQuizWorkbench
                key={shell.track}
                onOpenTutor={(ctx) => {
                  sound.playClick();
                  openTutor(ctx);
                }}
              />
            )}

            {activeTab === 'ASSESSMENT' && (
              <AssessmentWorkbench key={`${profileUserId}:${shell.track}`} scope={{ userId: profileUserId, language: shell.track }} />
            )}

            {activeTab === 'GENERATION' && (
              <GenerationWorkbench key={`${profileUserId}:${shell.track}`} userId={profileUserId} track={shell.track} />
            )}

            {activeTab === 'CARDS' && (
              <>
                <CardDraftWorkbench key={`drafts-${shell.track}`} />
                <FsrsCardWorkbench key={shell.track} />
              </>
            )}

            {activeTab === 'READING' && (
              <ReadingComprehensionWorkbench
                key={shell.track}
                onOpenTutor={(ctx) => {
                  sound.playClick();
                  openTutor(ctx);
                }}
              />
            )}

            {activeTab === 'WRITING' && <WritingStudioWorkbench key={shell.track} />}

            {activeTab === 'TEXTBOOK' && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: panelEnterDuration }}
              >
                <TextbookCurriculum
                  onStartLessonQuiz={startLessonQuiz}
                  onAddCardFromTextbook={(vocab) => addCards.mutateAsync([vocabToStudyCard(vocab)])}
                  onAddCardsBatch={(list) =>
                    addCards.mutateAsync(list.map((v, i) => vocabToStudyCard(v, i)))
                  }
                  onAskAiTutor={(selectedText, contextPrompt) => {
                    sound.playClick();
                    openTutor({
                      questionText: `${contextPrompt} “${selectedText}”`,
                      correctAnswer: selectedText,
                      skillTag: '教材精读 · 句法剖析',
                      explanation: `当前选中教材句段：“${selectedText}”。重点关注助词接续与语境敬体/简体用法。`,
                    });
                  }}
                />
              </motion.div>
            )}

            {activeTab === 'SHADOWING' && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: panelEnterDuration }}
              >
                <ListeningShadowingWorkbench
                  onOpenTutor={(ctx) => {
                    sound.playClick();
                    openTutor(ctx);
                  }}
                />
              </motion.div>
            )}

            {activeTab === 'PITCH' && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: panelEnterDuration }}
              >
                <PitchAccentCoach
                  onOpenTutor={(ctx) => {
                    sound.playClick();
                    openTutor(ctx);
                  }}
                />
              </motion.div>
            )}

            {activeTab === 'KANA' && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: panelEnterDuration }}
              >
                <KanaStudioWorkbench
                  onOpenTutor={(ctx) => {
                    sound.playClick();
                    openTutor(ctx);
                  }}
                />
              </motion.div>
            )}

            {activeTab === 'HANGUL' && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: panelEnterDuration }}
              >
                <HangulStudioWorkbench
                  onOpenTutor={(ctx) => {
                    sound.playClick();
                    openTutor(ctx);
                  }}
                />
              </motion.div>
            )}

            {activeTab === 'MISTAKES' && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: panelEnterDuration }}
              >
                <MistakeSprintWorkbench
                  onOpenTutor={(ctx) => {
                    sound.playClick();
                    openTutor(ctx);
                  }}
                />
              </motion.div>
            )}

            {activeTab === 'RADAR' && (
              <LearnerRadarDashboard
                cardsQuery={cardsQuery}
                mistakesQuery={mistakesQuery}
                metricsQuery={metricsQuery}
              />
            )}
            </Suspense>
          </ErrorBoundary>
          </div>
        </main>
  );
}
