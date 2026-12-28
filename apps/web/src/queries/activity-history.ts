import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DailyTaskProgressSchema, type DailyTaskProgress, type TargetLanguageCode } from '@lexdistill/protocol';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { sound } from '../utils/audio.js';
import { fireGoldenBurstConfetti, fireTaskCompletedConfetti } from '../utils/confetti.js';
import { toast } from 'sonner';
import { localActivityHistory, localProgress, localRecordActivity, usesLocalReview } from '../platform/local-review.js';
import { untilNextLearningDay } from './language-profile.js';
import { QUERY_KEYS } from './query-keys.js';

function parseActivity(value: unknown, userId: string, language: TargetLanguageCode) {
  const parsed = DailyTaskProgressSchema.safeParse(value);
  if (!parsed.success || !value || typeof value !== 'object' || !('language' in value) ||
      parsed.data.userId !== userId || value.language !== language) throw new Error('学习记录与当前档案不符。');
  const date = new Date(parsed.data.activityDate);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== parsed.data.activityDate) {
    throw new Error('学习记录日期无效。');
  }
  return parsed.data;
}

export function useActivityHistoryQuery(days: number, userId: string, language: TargetLanguageCode) {
  const local = usesLocalReview(userId);
  return useQuery<DailyTaskProgress[]>({
    queryKey: [...QUERY_KEYS.ACTIVITY_HISTORY, userId, days, language],
    ...(local ? {
      networkMode: 'always' as const,
      retry: false,
      gcTime: 0,
      refetchOnWindowFocus: true,
    } : {}),
    refetchInterval: query => local && !query.state.error
      ? untilNextLearningDay(query.state.data?.at(-1)?.activityDate) : false,
    queryFn: async ({ signal }) => {
      if (local) {
        const data = await localActivityHistory(language, days);
        if (!Array.isArray(data) || data.length !== days) throw new Error('学习记录天数不符。');
        const now = Date.now();
        return data.map((item, i) => {
          const row = parseActivity(item, userId, language);
          const expected = new Date(now - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10);
          if (row.activityDate !== expected) throw new Error('学习记录日期不连续或已过期。');
          return row;
        });
      }
      const url = new URL(`${GATEWAY_BASE_URL}/api/task/history/${encodeURIComponent(userId)}`);
      url.searchParams.set('days', String(days));
      url.searchParams.set('lang', language);
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error('学习足迹读取失败，请重试。');
      const data: unknown = await res.json();
      if (!Array.isArray(data) || data.length > days) throw new Error('学习记录格式无效。');
      const rows = data.map(row => parseActivity(row, userId, language));
      if (new Set(rows.map(row => row.activityDate)).size !== rows.length) throw new Error('学习记录日期重复。');
      return rows;
    },
    staleTime: local ? 0 : 30_000,
  });
}

/** Only a completed playback records time. Never automatically retry an uncertain write. */
export function useRecordListening(userId: string, language: TargetLanguageCode) {
  const client = useQueryClient();
  const local = usesLocalReview(userId);
  return useMutation({
    retry: false,
    ...(local ? { networkMode: 'always' as const } : {}),
    mutationFn: async (elapsedMs: number) => {
      if (local) {
        const durationMs = Math.round(elapsedMs);
        if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > 86_400_000) {
          throw new Error('听力时长无效，未保存本次记录。');
        }
        const listeningMinutes = durationMs / 60_000;
        const { dailyTask } = await localProgress(language);
        const { activityDate: date, listeningMinutes: expectedMinutes } = dailyTask;
        const saved = parseActivity(await localRecordActivity({
          kind: 'listening', language, date, expectedMinutes, durationMs,
        }), userId, language);
        if (saved.activityDate !== date || Math.abs(saved.listeningMinutes - (expectedMinutes + listeningMinutes)) > 1e-9) {
          throw new Error('听力时长回执不符，请核对今日记录。');
        }
        return;
      }
      const response = await fetch(`${GATEWAY_BASE_URL}/api/task/activity/${encodeURIComponent(userId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ listeningMinutes: elapsedMs / 60_000, language }),
      });
      if (!response.ok) throw new Error('听力时长保存失败');
    },
    onSuccess: () => {
      const current = useUserProfileStore.getState();
      if (current.profile.userId === userId) void current.fetchProfile(userId);
      for (const key of [QUERY_KEYS.PROFILE, QUERY_KEYS.DAILY_TASK, QUERY_KEYS.DAILY_PLAN, QUERY_KEYS.ACTIVITY_HISTORY]) {
        void client.invalidateQueries({ queryKey: key });
      }
    },
    onError: error => toast.error(error.message),
  });
}

type ManualEntry = { kind: 'quizzes' | 'cards'; date: string; expectedCount: number };

export function useManualActivity(userId: string, language: TargetLanguageCode, mode: 'app' | 'review') {
  const local = usesLocalReview(userId);
  const client = useQueryClient();
  const locked = useRef(false);
  const mutation = useMutation({
    retry: false,
    networkMode: 'always',
    meta: { reportsErrorInline: true },
    mutationFn: async ({ kind, date, expectedCount }: ManualEntry) => {
      if (date !== new Date().toISOString().slice(0, 10)) throw new Error('学习日已切换，请刷新。');
      if (local) {
        const raw = await localRecordActivity({ language, date, kind, expectedCount });
        const saved = parseActivity(raw, userId, language);
        const count = kind === 'cards' ? saved.cardsReviewedCount : saved.quizzesCount;
        if (saved.activityDate !== date || count !== expectedCount + 1) {
          throw new Error('补记回执不符，请核对最新记录。');
        }
        return saved;
      }
      const res = await fetch(`${GATEWAY_BASE_URL}/api/task/activity/${encodeURIComponent(userId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [kind]: 1, date, language }),
      });
      if (!res.ok) throw new Error('补记未确认。');
      const saved = parseActivity(await res.json(), userId, language);
      if (saved.activityDate !== date || (kind === 'cards' ? saved.cardsReviewedCount : saved.quizzesCount) < 1) {
        throw new Error('补记回执不符。');
      }
      return saved;
    },
    onSuccess: saved => {
      // A temporary review language must not replace the active profile in the store.
      if (mode === 'review') return;
      const current = useUserProfileStore.getState();
      if (current.profile.userId !== userId || current.profile.targetLanguage !== language) return;
      const previous = current.dailyTask;
      const sameDay = previous.userId === userId && previous.language === language && previous.activityDate === saved.activityDate;
      useUserProfileStore.setState({ dailyTask: saved });
      void current.fetchProfile(userId);
      if (saved.isGoalCompleted && !(sameDay && previous.isGoalCompleted)) {
        sound.playFanfare();
        fireTaskCompletedConfetti();
      } else if (saved.isOvertimeBurst && !(sameDay && previous.isOvertimeBurst)) {
        sound.playSuccess();
        fireGoldenBurstConfetti();
      }
    },
    onSettled: async () => {
      await Promise.all([QUERY_KEYS.ACTIVITY_HISTORY, QUERY_KEYS.DAILY_TASK, QUERY_KEYS.DAILY_PLAN, QUERY_KEYS.LEARNING_ANALYSIS].map(
        key => client.invalidateQueries({ queryKey: key }),
      ));
    },
  });
  return {
    pending: mutation.isPending,
    error: mutation.error?.message,
    record(kind: ManualEntry['kind'], date: string, expectedCount: number) {
      if (locked.current) return;
      locked.current = true;
      mutation.mutate({ kind, date, expectedCount }, { onSettled() { locked.current = false; } });
    },
  };
}
