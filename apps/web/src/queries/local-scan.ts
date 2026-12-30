import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { create } from 'zustand';
import { DEFAULT_AGENT_RUNTIME_ID } from '../config/agent-runtimes.js';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { invokeLocal, usesLocalReview } from '../platform/local-review.js';
import { coachScopeOf, usePreferencesStore } from '../stores/usePreferencesStore.js';
import { DEFAULT_USER_ID, QUERY_KEYS } from './query-keys.js';

type Change =
  | { action: 'start'; first: number; last: number }
  | { action: 'stop' | 'discard'; id: string }
  | { action: 'save'; id: string; pages: string[] };

const languageCode = z.enum(['en', 'ja', 'ko']);
const page = z.number().int().min(1).max(10000);
const name = z.string().min(1);
const base = z.object({ id: z.string().uuid(), first: page, last: page, filename: name }).strict();
const initial = base.extend({ filename: name.nullable() });
const receipt = z.object({
  userId: z.literal(DEFAULT_USER_ID),
  data: z.object({
    requestId: z.string().uuid(), taskId: z.string().regex(/^import_pdfscan_[a-f0-9-]{36}$/),
    documentId: z.string().regex(/^doc_pdfscan_[a-f0-9]{64}$/),
    title: name, filename: name, language: languageCode, lessons: z.number().int().positive(),
  }),
});
const report = z.object({
  userId: z.literal(DEFAULT_USER_ID), language: languageCode,
  job: z.discriminatedUnion('phase', [
    initial.extend({ phase: z.literal('picking') }),
    initial.extend({ phase: z.literal('failed'), message: name }),
    base.extend({ phase: z.literal('rendering') }),
    base.extend({ phase: z.literal('running') }),
    base.extend({ phase: z.literal('stopping') }),
    base.extend({ phase: z.literal('saving') }),
    base.extend({ phase: z.literal('review'), pages: z.array(z.string().trim().min(1)).min(1).max(4) }),
    base.extend({ phase: z.literal('saved'), receipt }),
  ]).nullable(),
}).strict();

export async function scanRequest(language: TrackLanguage, change: Change | { action: 'read' }) {
  if (!usesLocalReview(DEFAULT_USER_ID)) throw new Error('请在桌面默认档案中使用扫描识别。');
  const prefs = usePreferencesStore.getState();
  const scope = coachScopeOf(prefs, language);
  const request = change.action === 'start' ? {
    ...change, runtimeId: scope.runtimeId || prefs.agentRuntimeId || DEFAULT_AGENT_RUNTIME_ID,
    model: scope.modelId || null, effort: scope.effort || null,
  } : change;
  const result = report.safeParse(await invokeLocal('local_pdf_scan', { language, request }));
  const job = result.data?.job;
  if (!result.success || result.data.language !== language
    || (job && (job.last < job.first || job.last - job.first >= 4 || ('id' in change && job.id !== change.id)))
    || (job?.phase === 'review' && job.pages.length !== job.last - job.first + 1)
    || (job?.phase === 'saved' && (job.receipt.data.requestId !== job.id
      || job.receipt.data.filename !== job.filename || job.receipt.data.lessons !== job.last - job.first + 1))
    || (change.action === 'save' && job?.phase !== 'saved')) {
    throw new Error('无法核对扫描识别结果，请重新读取。');
  }
  return result.data;
}

// Unsaved corrections survive a view switch, never a restart or a different job.
const useEdits = create<Record<string, string[]>>(() => ({}));

export function useScanEdits(id: string, original: string[]) {
  const draft = useEdits(state => state[id] ?? original);
  const edit = (index: number, value: string) => useEdits.setState(state => ({
    [id]: (state[id] ?? original).map((page, i) => index === i ? value : page),
  }));
  return { draft, edit };
}

export function useLocalScan(language: TrackLanguage) {
  const client = useQueryClient();
  const queryKey = ['desktop', 'scan', DEFAULT_USER_ID, language] as const;
  const query = useQuery({
    queryKey, queryFn: () => scanRequest(language, { action: 'read' }),
    retry: false, gcTime: 0, networkMode: 'always',
    refetchInterval: q => {
      const job = q.state.data?.job;
      return job && !['review', 'failed', 'saved'].includes(job.phase) && !q.state.error ? 500 : false;
    },
  });
  const change = useMutation({
    mutationFn: (action: Change) => scanRequest(language, action),
    networkMode: 'always', retry: false, meta: { reportsErrorInline: true },
    onSuccess: async (data, action) => {
      if (action.action === 'save' || action.action === 'discard') {
        const edits = { ...useEdits.getState() };
        delete edits[action.id];
        useEdits.setState(edits, true);
      }
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
      if (data.job?.phase === 'saved') {
        void client.invalidateQueries({ queryKey: QUERY_KEYS.TEXTBOOKS });
        void client.invalidateQueries({ queryKey: QUERY_KEYS.DOCUMENTS });
      }
    },
    onError: () => client.invalidateQueries({ queryKey }),
  });
  return { query, change };
}
