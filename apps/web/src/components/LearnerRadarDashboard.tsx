import React from 'react';
import { motion } from 'framer-motion';
import { usesLocalReview } from '../platform/local-review.js';
import { LearningAnalysisPanel } from './LearningAnalysisPanel.js';
import { SkillPanel } from './learner-dashboard/SkillPanel.js';
import { StudyStreakHeatmap } from './StudyStreakHeatmap.js';
import { LevelCard } from './LevelCard.js';
import { EncounteredTermsHeat } from './EncounteredTermsHeat.js';
import { sound } from '../utils/audio.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import type { SkillRadarData } from '../queries/skill-radar.js';
import type { StudyCardItem, MistakeNotebookItem } from '../models/learning.js';
import { NextStepStrip, type NextStep } from './learner-dashboard/NextStepStrip.js';
import { EvidenceReports } from './assessment/EvidenceReports.js';
import { EvidenceOverview } from './learner-dashboard/EvidenceOverview.js';
import { sourceKind } from './learner-dashboard/source-view.js';

/** 查询快照：App 透传同 queryKey 的真实查询结果，展示层只读状态派生视图。 */
export interface RadarQuerySnapshot<T> {
  data: T | undefined;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  refetch: () => void;
}

interface LearnerRadarDashboardProps {
  cardsQuery: RadarQuerySnapshot<StudyCardItem[]>;
  mistakesQuery: RadarQuerySnapshot<MistakeNotebookItem[]>;
  metricsQuery: RadarQuerySnapshot<SkillRadarData>;
}

export function LearnerRadarDashboard({
  cardsQuery,
  mistakesQuery,
  metricsQuery,
}: LearnerRadarDashboardProps) {
  const setActiveTab = useStudySessionStore((s) => s.setActiveTab);
  const profile = useUserProfileStore((s) => s.profile);
  const shell = useLearningShell();

  const cards = cardsQuery.data;
  const mistakes = mistakesQuery.data;
  const metrics = metricsQuery.data?.allMetrics;
  const evidence = metricsQuery.data?.evidence;
  const cardsView = sourceKind(cards, cardsQuery.isLoading, cardsQuery.isError);
  const mistakesView = sourceKind(mistakes, mistakesQuery.isLoading, mistakesQuery.isError);
  const metricsView = sourceKind(metrics, metricsQuery.isLoading, metricsQuery.isError);
  const cardsStale = cardsQuery.isError && cards !== undefined;
  const mistakesStale = mistakesQuery.isError && mistakes !== undefined;
  const metricsStale = metricsQuery.isError && metrics !== undefined;

  const practicePercent = evidence?.accuracy == null ? null : Math.round(evidence.accuracy * 100);
  const unresolved = (mistakes ?? []).filter((m) => !m.isResolved).length;
  const nowIso = new Date().toISOString();
  const dueCards = (cards ?? []).filter((c) => !c.dueAt || c.dueAt <= nowIso).length;

  // 下一步：只用已就绪来源的真实计数排优先级，无依据时不渲染
  let nextStep: NextStep | null = null;
  if (mistakesView === 'ready' && unresolved > 0) {
    nextStep = { text: `错题本还有 ${unresolved} 道待攻克`, cta: '去清错题', tab: 'MISTAKES' };
  } else if (cardsView === 'ready' && dueCards > 0) {
    nextStep = { text: `${dueCards} 张闪卡到期待复习`, cta: '去复习闪卡', tab: 'CARDS' };
  } else if ((metricsView === 'ready' || metricsView === 'empty') && evidence?.attempts === 0) {
    nextStep = { text: '自适应练习还没有记录，可从一道题开始', cta: '去做题', tab: 'QUIZ' };
  } else if (metricsView === 'ready' && cardsView === 'ready' && mistakesView === 'ready') {
    nextStep = { text: '保持节奏，今日复习见今日计划', cta: '去今日学习', tab: 'TODAY' };
  }
  if (nextStep && ((nextStep.tab === 'MISTAKES' && mistakesStale) ||
    (nextStep.tab === 'CARDS' && cardsStale) || (nextStep.tab === 'QUIZ' && metricsStale))) {
    nextStep = { ...nextStep, text: `按上次记录：${nextStep.text}` };
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="w-full space-y-5"
    >
      <h1 className="text-2xl font-bold tracking-tight text-ink">我的学情</h1>
      {/* 档位状态机：当前档 + 升级提示 + 定级考 */}
      <LevelCard />

      {/* 下一步：真实证据支撑的单个动作 */}
      <NextStepStrip step={nextStep} />
      <EvidenceReports key={`${profile.userId}:${shell.track}`} scope={{ userId: profile.userId, language: shell.track }} />

      {/* 学情证据：正确率主卡 + 闪卡/错题独立状态 */}
      <EvidenceOverview
        metricsView={metricsView}
        metricsStale={metricsStale}
        practiceSummary={evidence === undefined ? '练习记录尚未读取，未测能力保持未知' : evidence.attempts > 0 ? `${evidence.correct}/${evidence.attempts} 次答对 · ${evidence.observedSkillCount} 个已练技能；不代表整体水平` : '常规练习暂无有效记录，未测能力保持未知'}
        practicePercent={practicePercent}
        observedSkillCount={evidence?.observedSkillCount ?? 0}
        onRefetchMetrics={() => void metricsQuery.refetch()}
        cardsView={cardsView}
        cardsStale={cardsStale}
        cardCount={cards?.length ?? 0}
        retentionLine={profile.totalCardsReviewed > 0 ? ` · 本地累计复习 ${profile.totalCardsReviewed} 次` : ' · 本地尚无复习记录'}
        onRefetchCards={() => void cardsQuery.refetch()}
        mistakesView={mistakesView}
        mistakesStale={mistakesStale}
        unresolved={unresolved}
        mistakesLine={unresolved === 0 && (mistakes?.length ?? 0) > 0 ? '项 · 已全部攻克' : '项待清零'}
        onRefetchMistakes={() => void mistakesQuery.refetch()}
      />

      {usesLocalReview(profile.userId) && (
        <LearningAnalysisPanel key={JSON.stringify(['analysis', profile.userId, shell.track])} userId={profile.userId} language={shell.track} />
      )}

      {/* 连续学习与 28 天热力图组件 */}
      <StudyStreakHeatmap />

      {/* 相遇词热力 */}
      <EncounteredTermsHeat key={JSON.stringify(['terms', profile.userId, shell.track])} language={shell.track} />

      <SkillPanel key={JSON.stringify(['skills', profile.userId, shell.track])} language={shell.track}
        metricsQuery={metricsQuery} onPractice={() => { sound.playClick(); setActiveTab('QUIZ'); }} />
    </motion.div>
  );
}
