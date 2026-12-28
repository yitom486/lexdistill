import React, { useRef, useState } from 'react';
import { LEVEL_THRESHOLDS } from '@lexdistill/learner-core';
import { toast } from 'sonner';
import { Award, GraduationCap } from 'lucide-react';
import { fireSuccessConfetti } from './magicui/index.js';
import { sound } from '../utils/audio.js';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import type { PlacementFinishInfo } from '../queries/practice-plan.js';
import { useLevelInfoQuery, type LevelInfo } from '../queries/profile-plan-analysis.js';
import { useStartPlacementMutation, useFinishPlacementMutation, type PlacementLevel } from '../queries/practice-plan.js';
import { PracticeRunWorkbench } from './practice/PracticeRunWorkbench.js';
import { Button } from './ui/button.js';
import { Badge } from './ui/badge.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';

const LEVEL_ORDER: PlacementLevel[] = ['NOVICE', 'BEGINNER', 'INTERMEDIATE', 'ADVANCED'];
const LEVEL_LABELS: Record<PlacementLevel, string> = {
  NOVICE: '零基础 / 入门',
  BEGINNER: '初级',
  INTERMEDIATE: '中级',
  ADVANCED: '高级',
};

/** 升级撒花：档位query变高即放（自动升降级由网关在落盘后求值）。 */
function useLevelUpWatcher(level: LevelInfo['level'] | undefined) {
  const prev = useRef<PlacementLevel | null>(null);
  React.useEffect(() => {
    if (!level) return;
    if (prev.current && LEVEL_ORDER.indexOf(level) > LEVEL_ORDER.indexOf(prev.current)) {
      fireSuccessConfetti();
      toast.success(`升级了：${LEVEL_LABELS[prev.current]} → ${LEVEL_LABELS[level]}，继续稳住`);
    }
    prev.current = level;
  }, [level]);
}

/**
 * 档位卡（画像页顶部）：当前档 + 升级提示 + 定级考入口。
 * 定级考在本卡内完成：开考 → runner 答题 → 交卷写档，不过可重考。
 */
export function LevelCard() {
  const shell = useLearningShell();
  const profileUserId = useUserProfileStore((s) => s.profile.userId || DEFAULT_USER_ID);
  return <PlacementCard key={`${profileUserId}:${shell.track}`} userId={profileUserId} language={shell.track} />;
}

export function PlacementCard({ userId, language }: { userId: string; language: TrackLanguage }) {
  const { data: info, isLoading, isError, refetch } = useLevelInfoQuery(userId, language);
  useLevelUpWatcher(info?.level);
  const startExam = useStartPlacementMutation(userId);
  const finishExam = useFinishPlacementMutation(userId);
  const [exam, setExam] = useState<{ examId: string; runId: string; target: PlacementLevel } | null>(null);
  const [result, setResult] = useState<PlacementFinishInfo | null>(null);

  if (result) {
    return (
      <section className="rounded-2xl border border-line-amber-500o30 bg-wash-amber-500o5 p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <GraduationCap className="w-4 h-4 text-tone-amber-600" />
          <h3 className="text-sm font-bold">
            {result.passed ? '考过了' : '差一点'} · 正确率 {Math.round(result.accuracy * 100)}%
            （{result.graded} 道
            {typeof result.distinctItems === 'number' && result.distinctItems < result.graded
              ? `，去重 ${result.distinctItems} 道`
              : ''}
            ）
          </h3>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" onClick={() => setResult(null)}>
            返回
          </Button>
        </div>
        {(result.groups ?? []).length > 0 && (
          <div className="space-y-1.5">
            {(result.groups ?? []).map((g) => (
              <div
                key={g.key}
                className="flex items-center justify-between gap-2 rounded-xl border border-line px-3 py-2 text-xs"
              >
                <span className="text-ink-mute-deep">
                  {g.label}：{g.correct}/{g.graded}（线 {g.minCorrect}）
                </span>
                {g.thin ? (
                  <Badge variant="amber" className="text-xs">
                    题量不足·暂不可晋级
                  </Badge>
                ) : g.met ? (
                  <Badge variant="emerald" className="text-xs">
                    达标
                  </Badge>
                ) : (
                  <Badge variant="destructive" className="text-xs">
                    未达标
                  </Badge>
                )}
              </div>
            ))}
            {(result.uncoveredGroups ?? []).length > 0 && (
              <p className="text-xs text-ink-stone-400">
                部分必考分项没有有效题目，暂不可晋级。
              </p>
            )}
          </div>
        )}
        <p className="text-xs text-ink-stone-500">
          {result.passed
            ? `已定为${LEVEL_LABELS[result.level]}。`
            : result.failReasons?.length
              ? result.failReasons.join('；')
              : '没通过可以重考（新卷重组；题库浅时可能遇到重复题）。'}
        </p>
      </section>
    );
  }

  if (exam) {
    return (
      <section className="rounded-2xl border border-line-amber-500o30 bg-wash-amber-500o5 p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <GraduationCap className="w-4 h-4 text-tone-amber-600" />
          <h3 className="text-sm font-bold">定级考 · 目标{LEVEL_LABELS[exam.target]}（{LEVEL_THRESHOLDS.examVocabQuestions} 道，总正确率 ≥{LEVEL_THRESHOLDS.examPass * 100}% 且各分项达标）</h3>
          <span className="flex-1" />
          <Button
            size="sm"
            disabled={finishExam.isPending}
            onClick={() => {
              sound.playClick();
              finishExam.mutate(
                { examId: exam.examId, runId: exam.runId, language, targetLevel: exam.target },
                {
                  onSuccess: (r) => {
                    if (r.passed) {
                      fireSuccessConfetti();
                      sound.playCorrect();
                      toast.success(`考过了：已定为${LEVEL_LABELS[r.level]}（正确率 ${Math.round(r.accuracy * 100)}%）`);
                    } else {
                      sound.playMistake();
                      toast.error(`差一点：正确率 ${Math.round(r.accuracy * 100)}%，看分项再补`);
                    }
                    setExam(null);
                    setResult(r);
                  },
                  onError: () => sound.playMistake(),
                }
              );
            }}
          >
            {finishExam.isPending ? '判卷中…' : '交卷'}
          </Button>
          <Button variant="ghost" size="sm" disabled={finishExam.isPending} onClick={() => setExam(null)}>
            稍后再考
          </Button>
        </div>
        {finishExam.isError && <p role="alert" className="text-sm text-destructive">{finishExam.error.message}</p>}
        <PracticeRunWorkbench
          placement
          runId={exam.runId}
          userId={userId}
          language={language}
          onExit={() => setExam(null)}
        />
      </section>
    );
  }

  const current = info?.level ?? 'NOVICE';
  const higher = LEVEL_ORDER.filter((l) => LEVEL_ORDER.indexOf(l) > LEVEL_ORDER.indexOf(current));

  // 首读中与无数据失败不伪装成已定档；无错误记录时沿用 NOVICE 默认
  if (isLoading && !info) {
    return (
      <section className="rounded-2xl border border-line-accent bg-paper-soft p-4 shadow-sm" aria-label="当前档位">
        <p className="text-xs text-ink-faint-soft">正在读取定级信息…</p>
      </section>
    );
  }
  if (isError && !info) {
    return (
      <section className="rounded-2xl border border-line-rose-500o20 bg-wash-rose-500o5 p-4 space-y-2" aria-label="当前档位">
        <p className="text-xs text-ink-rose-600-rose-400">定级信息读取失败，档位未知。</p>
        <Button size="sm" variant="ghost" onClick={() => void refetch()}>
          重试
        </Button>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-line-accent bg-paper-soft p-4 shadow-sm space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Award className="w-4 h-4 text-accent-ink" />
        <span className="text-sm font-bold text-ink">当前档位</span>
        <Badge variant="amber">{LEVEL_LABELS[current]}</Badge>
        <span className="flex-1" />
        {higher.map((lv, idx) => (
          <Button
            key={lv}
            size="sm"
            variant={idx === 0 ? 'default' : 'outline'}
            disabled={startExam.isPending}
            title={`考过即定为${LEVEL_LABELS[lv]}（${LEVEL_THRESHOLDS.examVocabQuestions} 道题，可重考）`}
            onClick={() => {
              sound.playClick();
              startExam.mutate(
                { language, targetLevel: lv },
                {
                  onSuccess: (r) => {
                    sound.playCorrect();
                    finishExam.reset();
                    setExam({ examId: r.exam.id, runId: r.runId, target: lv });
                    toast.success(`定级考已开考：目标${LEVEL_LABELS[lv]}，答完点交卷`);
                  },
                  onError: () => sound.playMistake(),
                }
              );
            }}
            className={idx === 0 ? 'font-semibold' : ''}
          >
            {startExam.isPending ? '开考中…' : `考${LEVEL_LABELS[lv]}`}
          </Button>
        ))}
      </div>
      {startExam.isError && <p role="alert" className="text-sm text-destructive">{startExam.error.message}</p>}
      <p className="text-xs text-ink-ghost">
        {info?.hint ? info.hint : `通过${higher[0] ? LEVEL_LABELS[higher[0]] : ''}阶段测评后升级`}
        <span className="text-ink-stone-400 ml-1.5">（日常失误不降级 · 收藏数量不计入晋级）</span>
        {language !== 'en' && <span className="block">开考前请先完成 {LEVEL_THRESHOLDS.examAlphabetQuestions} 道字母练习，晋级时字母正确率须达到 {LEVEL_THRESHOLDS.examPass * 100}%。</span>}
      </p>
      {isError && info && <p className="text-xs text-ink-faint-soft">档位可能不是最新。<Button size="sm" variant="ghost" onClick={() => void refetch()}>重试</Button></p>}
    </section>
  );
}
