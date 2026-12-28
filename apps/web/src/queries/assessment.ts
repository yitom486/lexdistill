import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  AssessmentLibrarySchema, AssessmentListItemSchema, AssessmentPaperSchema, ImportReceiptSchema,
  PracticeHistorySchema, QuestionPreviewSchema, ReadingProfileSchema,
  type AnswerAssessment, type AssessmentPaper, type OpenAssessment, type QuestionFile, type ReadingProfile, type TargetLanguageCode,
} from '@lexdistill/protocol';
import { usesLocalReview } from '../platform/local-review.js';
import { assessmentDigest, localAssessment, openLocalPaper, writeAssessment } from '../platform/assessment.js';
import { localPracticeHistory } from '../platform/evidence.js';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { QUERY_KEYS } from './query-keys.js';

export interface AssessmentScope { userId: string; language: TargetLanguageCode }

export const assessmentKey = (scope: AssessmentScope) => [...QUERY_KEYS.ASSESSMENT, scope.userId, scope.language];
const base = (scope: AssessmentScope) => `${GATEWAY_BASE_URL}/api/assessment/${encodeURIComponent(scope.userId)}/${scope.language}`;

export async function assessmentRequest(scope: AssessmentScope, path: string, body?: unknown, signal?: AbortSignal) {
  const response = await fetch(base(scope) + '/' + path, {
    ...(signal ? { signal } : {}),
    ...(body !== undefined ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (value && typeof value === 'object' && 'error' in value && value.error && typeof value.error === 'object'
      && 'userMessage' in value.error && typeof value.error.userMessage === 'string') throw new Error(value.error.userMessage);
    throw new Error('题库请求未确认，请重新读取。');
  }
  return value;
}

export function scoped<T extends AssessmentScope>(scope: AssessmentScope, value: T): T {
  if (value.userId !== scope.userId || value.language !== scope.language) throw new Error('学员或语种已变化，请重新读取。');
  return value;
}

const local = { retry: false, networkMode: 'always' } as const;

export function useAssessmentLibrary(scope: AssessmentScope) {
  return useQuery({
    ...local, queryKey: [...assessmentKey(scope), 'library'],
    queryFn: async ({ signal }) => scoped(scope, AssessmentLibrarySchema.parse(
      usesLocalReview(scope.userId) ? await localAssessment(scope.language, { kind: 'library' })
        : await assessmentRequest(scope, 'library', undefined, signal))),
  });
}

export function assessmentSuggestion(scope: AssessmentScope, kind: 'profile' | 'today' | 'next', signal?: AbortSignal) {
  if (usesLocalReview(scope.userId)) return localAssessment(scope.language, { kind });
  return assessmentRequest(scope, kind === 'profile' ? kind : kind + '-practice', undefined, signal);
}

export function useReadingProfile(scope: AssessmentScope) {
  return useQuery<ReadingProfile>({
    ...local, queryKey: [...assessmentKey(scope), 'profile'], enabled: scope.language === 'en',
    staleTime: 0, refetchOnWindowFocus: true,
    refetchInterval: query => {
      const profile = query.state.data;
      if (query.state.status !== 'success' || profile?.recommendation !== 'wait' || !profile.nextCheckAt) return false;
      return Math.max(1000, Math.min(86_400_000, Date.parse(profile.nextCheckAt) - Date.now()));
    },
    queryFn: async ({ signal }) => scoped(scope, ReadingProfileSchema.parse(
      await assessmentSuggestion(scope, 'profile', signal))),
  });
}

export const practiceHistoryKey = (scope: AssessmentScope) => [...assessmentKey(scope), 'history'];

export function usePracticeHistory(scope: AssessmentScope, offset = 0) {
  return useQuery({
    ...local, queryKey: [...practiceHistoryKey(scope), offset],
    queryFn: async ({ signal }) => {
      if (usesLocalReview(scope.userId)) return localPracticeHistory(scope.language, offset);
      const res = await fetch(`${GATEWAY_BASE_URL}/api/learning/history/${encodeURIComponent(scope.userId)}?lang=${scope.language}&offset=${offset}&limit=10`, { signal });
      if (!res.ok) throw new Error('读取练习依据失败。');
      return scoped(scope, PracticeHistorySchema.parse(await res.json()));
    },
  });
}

export function useAssessmentPapers(scope: AssessmentScope) {
  return useQuery({
    ...local, staleTime: 0, queryKey: [...assessmentKey(scope), 'papers'],
    queryFn: async ({ signal }) => AssessmentListItemSchema.array().parse(
      usesLocalReview(scope.userId) ? await localAssessment(scope.language, { kind: 'papers' })
        : await assessmentRequest(scope, 'papers', undefined, signal)),
  });
}

function parsePaper(scope: AssessmentScope, raw: unknown, id?: string) {
  const paper = scoped(scope, AssessmentPaperSchema.parse(raw));
  if (id && paper.id !== id) throw new Error('试卷回执不符，请重新读取。');
  return paper;
}

export function useAssessmentPaper(scope: AssessmentScope, id: string) {
  return useQuery({
    ...local, staleTime: 0, queryKey: [...assessmentKey(scope), 'paper', id],
    queryFn: async ({ signal }) => parsePaper(scope,
      usesLocalReview(scope.userId) ? await localAssessment(scope.language, { kind: 'paper', id })
        : await assessmentRequest(scope, 'papers/' + encodeURIComponent(id), undefined, signal), id),
  });
}

function cachePaper(client: QueryClient, scope: AssessmentScope, data: AssessmentPaper) {
  client.setQueryData<AssessmentPaper>([...assessmentKey(scope), 'paper', data.id],
    old => old && old.revision > data.revision ? old : data);
}

function invalidatePaperViews(client: QueryClient, scope: AssessmentScope, submitted = false) {
  for (const key of ['papers', 'profile', 'history', 'library', 'coverage', 'today-practice']) {
    void client.invalidateQueries({ queryKey: [...assessmentKey(scope), key] });
  }
  if (submitted) {
    for (const key of [QUERY_KEYS.PROFILE, QUERY_KEYS.ACTIVITY_HISTORY, QUERY_KEYS.DAILY_PLAN, QUERY_KEYS.DAILY_TASK, QUERY_KEYS.LEARNING_ANALYSIS]) {
      void client.invalidateQueries({ queryKey: key });
    }
    // On desktop the active progress query owns the profile refresh. Review-only never persists it.
    if (usesLocalReview(scope.userId)) return;
    const current = useUserProfileStore.getState();
    if (current.profile.userId === scope.userId && current.profile.targetLanguage === scope.language) {
      void current.fetchProfile(scope.userId);
    }
  }
}

export function useOpenAssessment(scope: AssessmentScope) {
  const client = useQueryClient();
  return useMutation({
    ...local,
    mutationFn: async (request: OpenAssessment) => {
      if (usesLocalReview(scope.userId)) {
        const receipt = await openLocalPaper(scope.language, request);
        const paper = parsePaper(scope, receipt.paper);
        const syllabus = 'syllabus' in receipt.request ? receipt.request.syllabus : null;
        const count = request.mode === 'check' ? 3 : 'origins' in request ? request.origins.length
          : request.syllabus.rows.reduce((total, row) => total + row.count, 0);
        if (paper.mode !== request.mode || paper.count !== count ||
            paper.items.some(item => (item.sourceKind === 'bundled') !== (request.mode === 'check')) ||
            JSON.stringify(paper.syllabus) !== JSON.stringify(syllabus)) {
          throw new Error('开卷回执不符，请核对试卷记录。');
        }
        return paper;
      }
      const result = parsePaper(scope, await assessmentRequest(scope, 'papers', request));
      if (result.mode !== request.mode) throw new Error('试卷模式不符，请重新读取。');
      return result;
    },
    onSuccess: data => {
      cachePaper(client, scope, data);
      invalidatePaperViews(client, scope);
    },
    onError: () => { void client.invalidateQueries({ queryKey: assessmentKey(scope) }); },
  });
}

export function useSaveAssessment(scope: AssessmentScope, id: string) {
  const client = useQueryClient();
  return useMutation({
    ...local,
    mutationFn: async ({ input, action }: { input: AnswerAssessment; action: 'draft' | 'submit' }) => {
      const data = usesLocalReview(scope.userId)
        ? await writeAssessment(scope.language, { kind: action, id, input })
        : await assessmentRequest(scope, 'papers/' + encodeURIComponent(id) + '/' + action, input);
      const paper = parsePaper(scope, data, id);
      if (paper.status !== (action === 'draft' ? 'open' : 'submitted') || paper.revision !== input.revision + 1 ||
          JSON.stringify(paper.answers) !== JSON.stringify(input.answers) || paper.assistance !== input.assistance) {
        throw new Error('作答回执不符，请重新读取。');
      }
      return paper;
    },
    // A lost reply may follow a successful commit. Never cache an unverified paper.
    onSettled: (data, _error, { action }) => {
      if (data) cachePaper(client, scope, data);
      if (data || action === 'submit') invalidatePaperViews(client, scope, action === 'submit');
    },
  });
}

export function useQuestionImport(scope: AssessmentScope) {
  const client = useQueryClient();
  const preview = useMutation({
    ...local, gcTime: 0, mutationFn: async (input: QuestionFile) => {
      if (!usesLocalReview(scope.userId)) {
        return QuestionPreviewSchema.parse(await assessmentRequest(scope, 'import/preview', input));
      }
      const result = QuestionPreviewSchema.parse(await localAssessment(scope.language, { kind: 'importPreview', file: input }));
      const digest = await assessmentDigest(input.text);
      const invalid = result.lines.filter(l => l.status === 'invalid').length;
      const changes = result.lines.filter(l => l.status === 'add' || l.status === 'link' || l.status === 'revision').length;
      if (result.digest !== digest || result.invalid !== invalid || result.changes !== changes ||
          result.lines.some((line, i) => line.row !== i + 1)) throw new Error('预览回执与文件不符。');
      return result;
    },
  });
  const commit = useMutation({
    ...local, gcTime: 0, mutationFn: async ({ input, token, digest, rows, changes }: {
      input: QuestionFile; token: string; digest: string; rows: number; changes: number;
    }) => {
      const receipt = ImportReceiptSchema.parse(usesLocalReview(scope.userId)
        ? await writeAssessment(scope.language, { kind: 'import', file: input, token })
        : await assessmentRequest(scope, 'import/commit', { ...input, token }));
      if (receipt.digest !== digest || receipt.created + receipt.skipped !== rows ||
          (receipt.created !== 0 && receipt.created !== changes)) {
        throw new Error('导入回执与文件不符，请检查本机题库。');
      }
      return receipt;
    },
    onSuccess: () => { void client.invalidateQueries({ queryKey: assessmentKey(scope) }); },
  });
  return { preview, commit };
}
