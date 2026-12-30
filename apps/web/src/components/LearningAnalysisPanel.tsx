import React from 'react';
import { domAnimation, LazyMotion, m as motion } from 'framer-motion';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { useMotionPreference } from '../hooks/useMotionPreference.js';
import { readCssDurationSeconds } from '../lib/css-tokens.js';
import { toast } from 'sonner';
import { Brain, RefreshCw, Lightbulb, Target, BookOpen, Sparkles } from 'lucide-react';
import type { LearningAnalysisReport, LearningSuggestion } from '@lexdistill/protocol';
import { useLearningAnalysisQuery, useRefreshLearningAnalysisMutation } from '../queries/profile-plan-analysis.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';

const SOURCE_LABEL: Record<LearningAnalysisReport['source'], { text: string; tone: string }> = {
  ai: { text: 'AI 分析', tone: 'bg-wash-blue-500o10 text-ink-blue-600 dark:text-ink-blue-400' },
  cached: { text: '同一份记录的旧报告', tone: 'bg-wash-amber-500o10 text-accent-ink' },
  'local-rules': { text: '本地规则建议', tone: 'bg-wash-emerald-500o10 text-ink-emerald-600-emerald-400' },
};

const KIND_ICON: Record<LearningSuggestion['kind'], React.ReactNode> = {
  WEAKNESS: <Target className="h-4 w-4 text-tone-rose-500" />,
  PLAN: <BookOpen className="h-4 w-4 text-ink-indigo-500" />,
  TIP: <Lightbulb className="h-4 w-4 text-tone-amber-500" />,
  ENCOURAGEMENT: <Sparkles className="h-4 w-4 text-tone-emerald-500" />,
};

/**
 * P4-C：AI 学习分析面板。
 * 模型不可用时展示上次可信分析或本地规则建议（source 徽标区分来源）；
 * AI 结论只给建议，不直接改学习状态。
 */
export function LearningAnalysisPanel({ userId, language, offline = false }: {
  userId?: string; language?: TrackLanguage; offline?: boolean;
}) {
  const { data, isLoading, isError, isFetching, refetch } = useLearningAnalysisQuery(userId, language, offline);
  const refresh = useRefreshLearningAnalysisMutation(userId, language);
  // R10：减少动态效果时级联延迟归零，列表直接呈现终态
  const reduceMotion = useMotionPreference();

  const report = data;
  const source = report?.source ?? 'local-rules';

  const handleRefresh = () => {
    refresh.mutate(undefined, {
      onSuccess: ({ report }) => {
        if (report.source === 'ai') toast.success('已生成学习建议');
        else toast.info(report.source === 'cached' ? '模型未生成新建议，展示同一份学习记录的旧报告。' : '模型未生成建议，展示本地规则结果。');
      },
      onError: () => toast.error('刷新分析失败，请稍后重试'),
    });
  };

  return (
    <section aria-label="学习分析" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Brain className="h-5 w-5 text-primary" />
          <h3 className="text-base font-semibold">学习分析</h3>
          {report && (
            <Badge variant="secondary" className={SOURCE_LABEL[source].tone}>
              {SOURCE_LABEL[source].text}
            </Badge>
          )}
        </div>
        {!offline && <Button
          variant="ghost"
          size="sm"
          onClick={handleRefresh}
          disabled={refresh.isPending}
          aria-label="把本语种学习统计和目标发送给所选模型，生成建议"
        >
          <RefreshCw className={`h-4 w-4 ${refresh.isPending ? 'animate-spin' : ''}`} />
          <span className="ml-1">发送学习统计给 AI 分析</span>
        </Button>}
      </header>

      {isLoading && <p className="text-sm text-muted-foreground">正在读取学习分析…</p>}
      {isError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        <span>{report ? '分析可能不是最新，当前显示上次读取的报告。' : '学习分析读取失败，请重试。'}</span>
        <Button variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>重新读取分析</Button>
      </div>}

      {report && (
        <>
          {report.summary !== report.suggestions[0]?.title && <p className="text-sm text-foreground/80">{report.summary}</p>}
          {report.suggestions.length > 0 && (
            <LazyMotion features={domAnimation}>
              <ul className="flex flex-col gap-2">
                {report.suggestions.map((s, idx) => (
                  <motion.li
                    key={`${s.kind}-${idx}`}
                    initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: reduceMotion ? 0 : idx * readCssDurationSeconds('--motion-analysis-stagger'), duration: readCssDurationSeconds('--motion-layout-enter-duration') }}
                    className="flex gap-2 rounded-lg border bg-background/60 p-2.5"
                  >
                    <span className="mt-0.5 shrink-0">{KIND_ICON[s.kind]}</span>
                    <div className="flex flex-col gap-0.5">
                      <span className="text-sm font-medium">{s.title}</span>
                      <span className="text-xs text-muted-foreground">{s.detail}</span>
                    </div>
                  </motion.li>
                ))}
              </ul>
            </LazyMotion>
          )}
        </>
      )}
    </section>
  );
}
