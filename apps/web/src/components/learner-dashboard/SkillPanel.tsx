import { useMemo, useState } from 'react';
import { PlacementCard } from '../LevelCard.js';
import { Award } from 'lucide-react';
import { getLearningShellConfig, type TrackLanguage } from '../../learning/learning-shell.js';
import { useLearnerProfileQuery, type SkillRadarData } from '../../queries/skill-radar.js';
import { Tabs, TabsList, TabsTrigger, TabsIndicator } from '../ui/tabs.js';
import { Button } from '../ui/button.js';
import { Progress } from '../ui/progress.js';
import { Badge } from '../ui/badge.js';
import { sourceKind, SourceRetry } from './source-view.js';

export function LocalSkillPanel({ language, userId }: { language: TrackLanguage; userId: string }) {
  const metricsQuery = useLearnerProfileQuery(userId, language);
  return <>
    <SkillPanel language={language} metricsQuery={metricsQuery} />
    <PlacementCard key={`${userId}:${language}`} userId={userId} language={language} />
  </>;
}

interface Props {
  language: TrackLanguage;
  metricsQuery: { data: SkillRadarData | undefined; isLoading: boolean; isError: boolean; refetch: () => void };
  onPractice?: () => void;
}

export function SkillPanel({ language, metricsQuery, onPractice }: Props) {
  const shell = getLearningShellConfig(language);
  const [metricDimension, setMetricDimension] = useState('ALL');
  const metrics = metricsQuery.data?.allMetrics;
  const evidence = metricsQuery.data?.evidence;
  const metricsView = sourceKind(metrics, metricsQuery.isLoading, metricsQuery.isError);
  const dimensionCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: metrics?.length ?? 0 };
    for (const m of metrics ?? []) counts[m.dimension] = (counts[m.dimension] ?? 0) + 1;
    return counts;
  }, [metrics]);
  const visibleMetrics = (metrics ?? []).filter(m => metricDimension === 'ALL' || m.dimension === metricDimension);

  return (
    <div className="surface-card rounded-2xl p-5 border border-line-hairline shadow-inner-hi space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-bold text-ink-mute flex items-center gap-2">
          <Award className="w-4 h-4 text-gold-warm" />
          {shell.trackName}技能画像 ({shell.copy.levelSchemeLabel})
        </h3>
        <Tabs
          value={metricDimension}
          onValueChange={(val) => {
            if (!val) return;
            setMetricDimension(val);
          }}
        >
          <TabsList className="h-auto flex-wrap bg-transparent p-0 border-0 gap-1">
            <TabsIndicator className="bg-gold-warm shadow-sm" />
            {[
              { key: 'ALL', label: '全部' },
              { key: 'GRAMMAR', label: '文法' },
              { key: 'VOCABULARY', label: '词汇' },
              { key: 'READING', label: '阅读' },
              { key: 'LISTENING', label: '听力' },
              { key: 'NUANCE_PRAGMATIC', label: '语感' },
            ].map(({ key, label }) => {
              const count = dimensionCounts[key] ?? 0;
              return (
                <TabsTrigger
                  key={key}
                  value={key}
                  className="px-2.5 py-1 text-xs aria-selected:text-tone-stone-950 aria-selected:font-bold"
                >
                  {label}
                  {count > 0 && (
                    <span className="ml-1 font-mono text-xs opacity-75">
                      {count}
                    </span>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>
      </div>

      {!onPractice && evidence && (
        <p className="text-sm text-ink-muted tabular-nums">
          常规练习正确率 {evidence.accuracy === null ? '待评测' : `${Math.round(evidence.accuracy * 100)}% · 答对 ${evidence.correct}/${evidence.attempts}`}
          {' · '}已练 {evidence.observedSkillCount} 个技能，未测技能不计入正确率。
        </p>
      )}
      {!onPractice && metricsQuery.isError && metrics && (
        <p role="alert" className="text-sm text-ink-muted">画像可能不是最新。<SourceRetry onRetry={metricsQuery.refetch} /></p>
      )}
      {metricsView === 'loading' && (
        <p className="text-xs text-ink-faint-soft">正在读取技能画像…</p>
      )}
      {metricsView === 'error' && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line-rose-500o20 bg-wash-rose-500o5 p-4">
          <p className="text-xs text-ink-rose-600-rose-400">技能画像读取失败。</p>
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => void metricsQuery.refetch()}>
            重试
          </Button>
        </div>
      )}
      {(metricsView === 'ready' || metricsView === 'empty') && visibleMetrics.length === 0 ? (
        <div className="py-8 px-4 text-center rounded-xl bg-veil-stone-100o50-stone-900o30 border border-dashed border-line-hairline">
          <p className="text-xs text-ink-ghost mb-2.5">
            {metrics?.length ? '这一类暂无技能记录。' : onPractice ? shell.copy.emptySkillsHint : '暂无技能记录。请在完整模式中完成练习后再查看。'}
          </p>
          {onPractice && <Button variant="outline" size="sm" onClick={onPractice} className="text-xs font-semibold">
            前往自适应做题 →
          </Button>}
        </div>
      ) : (metricsView === 'ready' || metricsView === 'empty') && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {visibleMetrics.map((metric) => {
            const isAssessed = metric.totalAttempts > 0;
            const signal = metric.status;
            const isWeak = signal === 'WEAKNESS';
            const isStrong = signal === 'STRENGTH';

            return (
              <div
                key={metric.id}
                className="p-4 rounded-xl bg-veil-stone-100o70-stone-900o50 border border-line-hairline space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-ink-soft">
                    {metric.name}
                  </span>
                  <Badge
                    variant={isStrong ? 'emerald' : isWeak ? 'destructive' : 'gold'}
                    className="rounded font-mono"
                  >
                    {isAssessed ? `答对 ${metric.correctAttempts}/${metric.totalAttempts}` : '待练习'}
                  </Badge>
                </div>

                {isAssessed && <Progress
                  value={metric.correctAttempts / metric.totalAttempts * 100}
                  indicatorClassName={
                    isStrong ? 'bg-tone-emerald-500' : isWeak ? 'bg-tone-rose-500' : 'bg-gold-warm'
                  }
                />}

                <div className="flex justify-between items-center text-xs text-ink-faint pt-1">
                  <span>{metric.totalAttempts === 1 ? '仅练习一次，换一道题再观察' : `总练习 ${metric.totalAttempts} 次 · 连续错误 ${metric.consecutiveErrors} 次`}</span>
                  {isWeak && onPractice && (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={onPractice}
                      className="h-auto p-0 text-xs font-bold text-gold-warm hover:underline"
                    >
                      去做题 →
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
