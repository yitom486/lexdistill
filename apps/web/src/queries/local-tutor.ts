import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { DEFAULT_AGENT_RUNTIME_ID } from '../config/agent-runtimes.js';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { invokeLocal, usesLocalReview } from '../platform/local-review.js';
import { coachScopeOf, usePreferencesStore } from '../stores/usePreferencesStore.js';
import { DEFAULT_USER_ID } from './query-keys.js';

type Change =
  | { action: 'send'; previous: string | null; text: string; learning: boolean; savedId: string | null }
  | { action: 'openSaved' }
  | { action: 'closeSaved'; savedId: string; previous: string | null; forget: boolean }
  | { action: 'answer'; turnId: string; ticket: string; allow: boolean }
  | { action: 'stop' | 'reset'; turnId: string };

const report = z.object({
  userId: z.literal(DEFAULT_USER_ID),
  language: z.enum(['en', 'ja', 'ko']),
  learning: z.boolean(),
  savedId: z.string().uuid().nullable(),
  approval: z.object({
    id: z.string().uuid(), turnId: z.string().uuid(),
    tool: z.enum(['skillTotals', 'weakSkills', 'dueCards']),
  }).strict().optional(),
  phase: z.enum(['ready', 'running', 'stopping', 'failed']),
  error: z.string().min(1).nullable(),
  turns: z.array(z.object({
    id: z.string().uuid(), question: z.string().min(1), answer: z.string(), cancelled: z.boolean(),
  }).strict()).max(20),
}).strict();

export async function tutorRequest(language: TrackLanguage, action: Change | { action: 'read' }) {
  if (!usesLocalReview(DEFAULT_USER_ID)) throw new Error('请在桌面默认档案中使用导师。');
  const prefs = usePreferencesStore.getState();
  const scope = coachScopeOf(prefs, language);
  const request = action.action === 'send' || action.action === 'openSaved' ? {
    ...action,
    runtimeId: scope.runtimeId || prefs.agentRuntimeId || DEFAULT_AGENT_RUNTIME_ID,
    model: scope.modelId || null, effort: scope.effort || null,
  } : action;
  const parsed = report.safeParse(await invokeLocal('local_tutor', { language, request }));
  if (!parsed.success || parsed.data.language !== language
    || (parsed.data.phase === 'failed') !== Boolean(parsed.data.error)
    || (parsed.data.phase !== 'ready' && !parsed.data.turns.length)
    || new Set(parsed.data.turns.map(t => t.id)).size !== parsed.data.turns.length) {
    throw new Error('无法核对导师回执，请重新读取。');
  }
  const last = parsed.data.turns.at(-1);
  const { approval, learning, phase, savedId } = parsed.data;
  if ((approval && (!learning || phase !== 'running' || approval.turnId !== last?.id))
    || (learning && (!last || savedId))
    || (action.action === 'openSaved' && (!savedId || (phase !== 'ready' && phase !== 'failed')))
    || (action.action === 'closeSaved' && (last || savedId))
    || (action.action === 'answer' && (!learning || last?.id !== action.turnId || approval?.id === action.ticket))
    || (action.action === 'send' && (savedId !== action.savedId || learning !== action.learning || !last || last.id === action.previous || last.question !== action.text.trim()))
    || (action.action === 'stop' && last?.id !== action.turnId)
    || (action.action === 'reset' && (last || savedId))) {
    throw new Error('导师回合已变化，请重新读取。');
  }
  return parsed.data;
}

export function useLocalTutor(language: TrackLanguage, visible: boolean) {
  const client = useQueryClient();
  const queryKey = ['desktop', 'tutor', DEFAULT_USER_ID, language] as const;
  const query = useQuery({
    enabled: visible, subscribed: visible,
    queryKey, queryFn: () => tutorRequest(language, { action: 'read' }),
    networkMode: 'always', retry: false, gcTime: 0,
    refetchInterval: q => !q.state.error && (q.state.data?.phase === 'running' || q.state.data?.phase === 'stopping') ? 350 : false,
    meta: { reportsErrorInline: true },
  });
  const change = useMutation({
    mutationFn: (action: Change) => tutorRequest(language, action),
    networkMode: 'always', retry: false, meta: { reportsErrorInline: true },
    onSuccess: async data => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
    },
    onError: () => client.invalidateQueries({ queryKey }),
  });
  return { query, change };
}
