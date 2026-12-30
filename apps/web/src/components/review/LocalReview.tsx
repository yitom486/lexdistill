import { Layers, Sparkles } from 'lucide-react';
import { StudyPanelBoundary } from './StudyPanelBoundary.js';
import { NavigationToggle, StudyNavigation, type StudyPanel } from './StudyNavigation.js';
import { StudyOverview, ReviewBanner } from './StudyOverview.js';
import { AppearanceMenu } from './AppearanceMenu.js';
import { useTtsStore } from '../../stores/useTtsStore.js';
import { localSpeechReady } from '../../utils/audio.js';
import { lazy, Suspense, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CardReviewRating, Flashcard } from '@lexdistill/protocol';
import { normalizeTrackLanguage, type TrackLanguage } from '../../learning/learning-shell.js';
import { localCards, localGrade, usesLocalReview } from '../../platform/local-review.js';
import { findStudyGoalOption } from '../../config/learner-profile-options.js';
import { useDesktopProgress } from '../../queries/language-profile.js';
import { studyCardFromRow } from '../../lib/review-card.js';
import { QUERY_KEYS } from '../../queries/query-keys.js';
import { refreshDesktopProgress, useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { DesktopWindowControls } from '../DesktopWindowControls.js';
import { FsrsCardStage } from '../FsrsCardStage.js';
import { Button } from '../ui/button.js';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs.js';

const AnkiTemplateWorkbench = lazy(() => import('../AnkiTemplateWorkbench.js')
  .then(module => ({ default: module.AnkiTemplateWorkbench })));
const UserProfileModal = lazy(() => import('../UserProfileModal.js')
  .then(module => ({ default: module.UserProfileModal })));
const LocalTutor = lazy(() => import('./LocalTutor.js'));
const StudyPanelContent = lazy(() => import('./StudyPanelContent.js'));
const speechLanguages = { en: 'EN', ja: 'JA', ko: 'KO' } as const;

type Navigation = { onReturn?: (() => void) | undefined };
type ProgressQuery = ReturnType<typeof useDesktopProgress>;

function LocalQueue({ language, onReturn, progress }: Navigation & {
  language: TrackLanguage;
  progress: ProgressQuery;
}) {
  const client = useQueryClient();
  const [panel, setPanel] = useState<StudyPanel>('review');
  // Load on first use. Hiding detaches the query but retains the in-memory draft.
  const [tutorOpen, setTutorOpen] = useState<boolean>();
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const editing = useUserProfileStore(s => s.isProfileModalOpen);
  const speechReady = useTtsStore(s => localSpeechReady(s, speechLanguages[language]));
  const settings = useMutation({
    networkMode: 'always',
    retry: false,
    meta: { reportsErrorInline: true },
    mutationFn: () => refreshDesktopProgress(),
    onSuccess: () => useUserProfileStore.getState().setProfileModalOpen(true),
  });
  const [revealed, setRevealed] = useState<Flashcard>();
  const queue = useQuery({
    queryKey: ['desktop', 'local-review', language],
    queryFn: () => localCards(language, true),
    networkMode: 'always',
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
    refetchInterval: query => {
      const page = query.state.data;
      if (!page?.nextDueAtMs || page.dueCount || query.state.error) return false;
      return Math.max(1000, Math.min(2_147_483_647, page.nextDueAtMs - Date.now()));
    },
  });
  const refresh = () => Promise.all([
    queue.refetch(), progress.refetch(),
    client.invalidateQueries({ queryKey: QUERY_KEYS.ACTIVITY_HISTORY }),
    client.invalidateQueries({ queryKey: QUERY_KEYS.LEARNING_ANALYSIS }),
    client.invalidateQueries({ queryKey: QUERY_KEYS.DAILY_PLAN }),
    client.invalidateQueries({ queryKey: QUERY_KEYS.PROFILE }),
  ]);
  const current = queue.data?.cards[0];
  // A refresh can advance the queue when another window submits a rating.
  const flipped = !!current && revealed === current;
  const grade = useMutation({
    mutationFn: (rating: CardReviewRating) => {
      if (!current) throw new Error('请重新读取卡片。');
      return localGrade(current.id, rating, current.fsrs.dueAt, current.fsrs.reps);
    },
    networkMode: 'always',
    meta: { reportsErrorInline: true },
    retry: false,
    onSuccess: async () => {
      setRevealed(undefined);
      await refresh();
    },
  });
  const busy = grade.isPending || queue.isFetching || settings.isPending || editing;
  const failure = grade.error ?? queue.error;
  const { profile, dailyTask } = progress.data!;
  const goal = findStudyGoalOption(profile.studyGoal, language)?.label ?? profile.studyGoal;
  const counts = !failure && queue.data ? `待复习 ${queue.data.dueCount} / 共 ${queue.data.total} 张` : '';
  return (
    <>
      <header data-tauri-drag-region className="flex min-h-16 shrink-0 flex-wrap items-center gap-2 border-b border-line-hairline bg-surface pl-4">
        <div data-tauri-drag-region className="flex items-center gap-2 md:w-41">
          <span className="grid size-8 place-items-center rounded-xl bg-action text-on-action">
            <Layers className="size-5" />
          </span>
          <span data-tauri-drag-region className="hidden text-lg font-bold tracking-tight md:block">LexDistill</span>
        </div>
        <NavigationToggle />
        <TabsList aria-label="学习语种" className="border-0 bg-surface-dim p-0.5">
          <TabsTrigger value="en" disabled={busy}>英语</TabsTrigger>
          <TabsTrigger value="ja" disabled={busy}>日语</TabsTrigger>
          <TabsTrigger value="ko" disabled={busy}>韩语</TabsTrigger>
        </TabsList>
        <div data-tauri-drag-region className="h-full flex-1" />
        <AppearanceMenu />
        <Button aria-expanded={!!tutorOpen} onClick={() => setTutorOpen(open => !open)}>
          <Sparkles className="size-4" />{tutorOpen ? '收起导师' : 'AI 导师'}
        </Button>
        <DesktopWindowControls showDivider={false} />
      </header>
      <div className="flex min-h-0 flex-1">
        <StudyNavigation panel={panel} select={setPanel} busy={busy} settings={() => settings.mutate()}
          name={profile.displayName} onReturn={onReturn} />
        <div className="mx-auto flex min-w-0 max-w-340 flex-1 flex-col gap-4 overflow-hidden p-3 md:flex-row lg:gap-5 lg:p-5 xl:gap-6 xl:p-6">
          <StudyPanelBoundary selection={panel} message="正在打开学习面板…">
            <div key={panel} className="min-w-0 flex-1 space-y-4 overflow-y-auto">
              {settings.error && <p role="alert">{settings.error.message}</p>}
              {panel === 'review' ? <>
                <ReviewBanner goal={goal} counts={counts} />
                {failure ? <div className="space-y-4 rounded-2xl border border-line p-6 text-center">
                  <p role="alert">{failure.message}</p>
                  <Button disabled={busy} onClick={() => { grade.reset(); setRevealed(undefined); void refresh(); }}>重新读取</Button>
                </div> : current ? <FsrsCardStage
                  cardSpeechLang={speechReady ? speechLanguages[language] : undefined}
                  key={current.id} active={!templatesOpen && !editing} card={studyCardFromRow(current)} cardFlipped={flipped} reviewPending={busy}
                  onFlip={() => { if (!busy) setRevealed(flipped ? undefined : current); }}
                  onReview={rating => { if (flipped && !busy) grade.mutate(rating); }}
                /> : busy ? <p role="status">正在读取卡片…</p> : (
                  <div className="space-y-3 rounded-2xl border border-line bg-surface p-8 text-center">
                    <h2 className="text-lg font-semibold">{queue.data?.total ? '当前没有到期卡片' : '这个语种还没有卡片'}</h2>
                    {queue.data?.nextDueAtMs && <p>下次复习 · {new Date(queue.data.nextDueAtMs).toLocaleString('zh-CN')}</p>}
                    <Button variant="outline" onClick={() => void refresh()}>刷新队列</Button>
                  </div>
                )}
                <p className="text-center text-sm text-ink-muted">评分保存在本机学习库。卡片朗读需先配置本机语音服务。</p>
              </> : <>
                <div className="flex flex-wrap justify-between gap-2 text-sm text-ink-muted">
                  <span>{goal}</span><span role="status">{counts}</span>
                </div>
                <StudyPanelContent panel={panel} profile={profile} speechLanguage={speechLanguages[language]}
                  currentCard={failure || busy ? undefined : current} />
              </>}
            </div>
          </StudyPanelBoundary>
          <aside className={`min-w-0 space-y-4 overflow-y-auto max-md:max-h-[42%] ${tutorOpen ? 'md:w-70 lg:w-82 xl:w-92' : 'md:w-53 lg:w-58 xl:w-66'}`}>
            {tutorOpen !== undefined && (
              <Suspense fallback={<p role="status">正在打开导师…</p>}>
                <LocalTutor language={language} visible={tutorOpen} />
              </Suspense>
            )}
            {!tutorOpen && <StudyOverview daily={dailyTask} panel={panel} select={setPanel} templates={() => setTemplatesOpen(true)} />}
          </aside>
        </div>
      </div>
      {templatesOpen && (
        <Suspense fallback={<span role="status">正在打开卡片模板…</span>}>
          <AnkiTemplateWorkbench open onOpenChange={setTemplatesOpen} />
        </Suspense>
      )}
    </>
  );
}

export function LocalReview({ onReturn }: Navigation) {
  const userId = useUserProfileStore(s => s.profile.userId);
  const editing = useUserProfileStore(s => s.isProfileModalOpen);
  // An explicit local selection is temporary. Before that, follow SQLite, not the WebView cache.
  const [selected, setSelected] = useState<TrackLanguage>();
  const progress = useDesktopProgress(userId, 'review', selected);
  const language = progress.data?.profile.targetLanguage;
  const failure = usesLocalReview(userId)
    ? progress.error?.message
    : '当前档案需要连接学习服务，无法使用本地复习。';
  return (
    <main className="min-h-dvh bg-paper text-ink">
      {(!language || failure) && (<header data-tauri-drag-region className="flex items-center justify-between border-b border-line pl-5">
        LexDistill
        <DesktopWindowControls showDivider={false} />
      </header>)}
      {!failure && language ? (
        <Tabs value={language} onValueChange={value => setSelected(normalizeTrackLanguage(value))}
          className="flex h-dvh min-w-0 flex-col overflow-hidden">
          <LocalQueue key={language} language={language} onReturn={onReturn} progress={progress} />
        </Tabs>
      ) : <div className="m-auto max-w-md space-y-4 p-6">
        {failure ? <p role="alert">{failure}</p> : <p role="status">正在读取学习进度…</p>}
        {progress.isError && <Button disabled={progress.isFetching} onClick={() => void progress.refetch()}>重新读取</Button>}
        {selected && failure && <Button variant="outline" onClick={() => setSelected(undefined)}>返回当前语种</Button>}
        {onReturn && <Button variant="outline" onClick={onReturn}>返回连接页</Button>}
      </div>}
      {editing && (
        <Suspense fallback={<span role="status">正在打开学习设置…</span>}>
          <UserProfileModal onSaved={() => setSelected(undefined)} />
        </Suspense>
      )}
    </main>
  );
}
