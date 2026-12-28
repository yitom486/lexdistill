import { lazy, Suspense, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CardReviewRating, Flashcard } from '@lexdistill/protocol';
import { normalizeTrackLanguage, type TrackLanguage } from '../../learning/learning-shell.js';
import { localCards, localGrade, usesLocalReview } from '../../platform/local-review.js';
import { findStudyGoalOption } from '../../config/learner-profile-options.js';
import { useDesktopProgress } from '../../queries/language-profile.js';
import { studyCardFromRow } from '../../queries/cards-mistakes-questions.js';
import { QUERY_KEYS } from '../../queries/query-keys.js';
import { CustomDictionaryImport } from '../settings/CustomDictionaryImport.js';
import { DictionaryPackageList } from '../settings/DictionaryPackageList.js';
import { LocalQuestions } from './LocalQuestions.js';
import { LocalPlan } from './LocalPlan.js';
import { LocalCurriculum } from './LocalCurriculum.js';
import { LocalApkg } from './LocalApkg.js';
import { SettingsAnkiSection } from '../settings/SettingsAnkiSection.js';
import { AnkiTemplateWorkbench } from '../AnkiTemplateWorkbench.js';
import { PracticeQueueToCardsPanel } from '../PracticeQueueToCardsPanel.js';
import { CardDraftList } from '../CardDraftWorkbench.js';
import { VocabularyLibraryPanel } from '../VocabularyLibraryPanel.js';
import { LocalWordlists } from '../dictionary/LocalWordlists.js';
import { LocalDictionarySearch } from '../dictionary/LocalDictionarySearch.js';
import { RecentSearches } from '../dictionary/RecentSearches.js';
import { EncounteredTermsHeat } from '../EncounteredTermsHeat.js';
import { LearningAnalysisPanel } from '../LearningAnalysisPanel.js';
import { LocalSkillPanel } from '../learner-dashboard/SkillPanel.js';
import { ActivityHistory } from '../StudyStreakHeatmap.js';
import { UserProfileModal } from '../UserProfileModal.js';
import { refreshDesktopProgress, useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { DesktopWindowControls } from '../DesktopWindowControls.js';
import { FsrsCardStage } from '../FsrsCardStage.js';
import { Button } from '../ui/button.js';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs.js';

const LocalPracticePlans = lazy(() => import('./LocalPracticePlans.js'));
const LocalAssessments = lazy(() => import('./LocalAssessments.js'));
const LocalTextbooks = lazy(() => import('./LocalTextbooks.js'));
const LocalGeneration = lazy(() => import('./LocalGeneration.js'));
const LocalReading = lazy(() => import('./LocalReading.js'));
const LocalEvidence = lazy(() => import('./LocalEvidence.js'));
const MistakeSprintWorkbench = lazy(() =>
  import('../MistakeSprintWorkbench.js').then(module => ({ default: module.MistakeSprintWorkbench }))
);

type Navigation = { onReturn?: (() => void) | undefined };
type ProgressQuery = ReturnType<typeof useDesktopProgress>;

const panels = [
  ['packages', '词典包与查词', '收起词典'],
  ['searches', '最近查词', '收起查词记录'],
  ['terms', '相遇词', '收起相遇词'],
  ['skills', '技能画像', '收起画像'],
  ['analysis', '学习分析', '收起分析'],
  ['history', '学习历史', '收起历史'],
  ['wordlists', '单词表', '收起单词表'],
  ['vocabulary', '词汇库', '收起词汇库'],
  ['drafts', '生词草稿', '收起草稿'],
  ['practice', '练习队列', '收起练习队列'],
  ['anki', 'Anki 设置', '收起 Anki 设置'],
  ['curriculum', '本地课程', '收起课程'],
  ['plan', '今日计划', '收起计划'],
  ['mistakes', '错题本', '收起错题本'],
  ['questions', '本地题库', '收起题库'],
  ['evidence', '练习记录', '收起记录'],
  ['plans', '练习计划', '收起练习计划'],
  ['reading', '阅读练习', '收起阅读'],
  ['assessments', '测评题库', '收起测评'],
  ['generation', '出题历史', '收起出题历史'],
  ['textbooks', '本地教材', '收起教材'],
] as const;

function LocalQueue({ language, onReturn, progress }: Navigation & {
  language: TrackLanguage;
  progress: ProgressQuery;
}) {
  const client = useQueryClient();
  const [panel, setPanel] = useState<typeof panels[number][0]>();
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const editing = useUserProfileStore(s => s.isProfileModalOpen);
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
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">本地复习</h1>
        <div className="flex flex-wrap gap-2">
          {panels.map(([id, label, close]) => (
            <Button key={id} variant="outline" aria-expanded={panel === id} onClick={() => setPanel(panel === id ? undefined : id)}>
              {panel === id ? close : label}
            </Button>
          ))}
          <Button variant="outline" onClick={() => setTemplatesOpen(true)}>卡片模板</Button>
          <Button variant="outline" disabled={busy} onClick={() => settings.mutate()}>学习设置</Button>
          {onReturn && <Button variant="outline" disabled={busy} onClick={onReturn}>返回连接页</Button>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList>
          <TabsTrigger value="en" disabled={busy}>英语</TabsTrigger>
          <TabsTrigger value="ja" disabled={busy}>日语</TabsTrigger>
          <TabsTrigger value="ko" disabled={busy}>韩语</TabsTrigger>
        </TabsList>
        {!failure && queue.data && <span className="text-sm text-ink-muted" role="status">
          待复习 {queue.data.dueCount} / 共 {queue.data.total} 张
        </span>}
      </div>
      {settings.error && <p role="alert">{settings.error.message}</p>}
      <section aria-label="今日学习进度" className="space-y-1 rounded-2xl border border-line px-5 py-3 text-sm">
        <div className="flex flex-wrap justify-between gap-x-4">
          <span className="font-medium">{profile.displayName} · {findStudyGoalOption(profile.studyGoal, language)?.label ?? profile.studyGoal}</span>
          <span className="text-ink-muted">{dailyTask.activityDate} UTC</span>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
          <span>今日复习 {dailyTask.cardsReviewedCount} / {dailyTask.dailyGoalCards}</span>
          <span>今日答题 {dailyTask.quizzesCount} / {dailyTask.dailyGoalQuizzes}</span>
          <span>连续打卡 {dailyTask.streakDays} 天</span>
          {dailyTask.isGoalCompleted && <span className="text-accent-ink">今日已打卡</span>}
        </div>
      </section>
      {panel === 'mistakes' && (
        <Suspense fallback={<p role="status">正在打开错题本…</p>}>
          <MistakeSprintWorkbench offlineLanguage={language} />
        </Suspense>
      )}
      {panel === 'generation' && (
        <Suspense fallback={<p role="status">正在打开出题历史…</p>}>
          <LocalGeneration language={language} userId={profile.userId} />
        </Suspense>
      )}
      {panel === 'textbooks' && (
        <Suspense fallback={<p role="status">正在打开教材…</p>}>
          <LocalTextbooks key={language} language={language} userId={profile.userId} />
        </Suspense>
      )}
      {panel === 'assessments' && (
        <Suspense fallback={<p role="status">正在打开测评题库…</p>}>
          <LocalAssessments key={language} language={language} userId={profile.userId} />
        </Suspense>
      )}
      {panel === 'reading' && (
        <Suspense fallback={<p role="status">正在打开阅读练习…</p>}>
          <LocalReading key={language} language={language} userId={profile.userId} />
        </Suspense>
      )}
      {panel === 'plans' && (
        <Suspense fallback={<p role="status">正在打开练习计划…</p>}>
          <LocalPracticePlans key={language} language={language} userId={profile.userId} />
        </Suspense>
      )}
      {panel === 'evidence' && (
        <Suspense fallback={<p role="status">正在打开练习记录…</p>}>
          <LocalEvidence profile={profile} />
        </Suspense>
      )}
      {panel === 'questions' && <LocalQuestions key={language} language={language} />}
      {panel === 'plan' && <LocalPlan profile={profile} />}
      {panel === 'curriculum' && <LocalCurriculum language={language} />}
      {templatesOpen && <AnkiTemplateWorkbench open onOpenChange={setTemplatesOpen} />}
      {panel === 'anki' && <SettingsAnkiSection isConnected={false} active currentCard={failure || busy ? undefined : current} />}
      {panel === 'practice' && <PracticeQueueToCardsPanel language={language} />}
      {panel === 'drafts' && <CardDraftList language={language} offline />}
      {panel === 'vocabulary' && <VocabularyLibraryPanel language={language} offline />}
      {panel === 'wordlists' && <LocalWordlists language={language} dailyGoal={profile.dailyGoalNewWords} />}
      {panel === 'anki' && <LocalApkg language={language} />}
      {panel === 'packages' && <LocalDictionarySearch language={language} />}
      {panel === 'packages' && (
        <section aria-label="离线词典包" className="space-y-2">
          <h2 className="font-medium">本机词典包</h2>
          <p className="text-sm text-ink-muted">本机所有档案共用词典。内置包需联网下载，自备 ZIP 可离线安装。</p>
          <DictionaryPackageList active isConnected={false} />
          <CustomDictionaryImport key={language} initialLanguage={language} isConnected={false} />
        </section>
      )}
      {panel === 'searches' && <RecentSearches language={language} />}
      {panel === 'terms' && <EncounteredTermsHeat key={language} language={language} offline />}
      {panel === 'analysis' && <LearningAnalysisPanel userId={profile.userId} language={language} offline />}
      {panel === 'skills' && <LocalSkillPanel language={language} userId={profile.userId} />}
      {panel === 'history' && <ActivityHistory profile={profile} mode="review" />}
      {failure ? <div className="space-y-4 rounded-2xl border border-line p-6 text-center">
        <p role="alert">{failure.message}</p>
        <Button disabled={busy} onClick={() => { grade.reset(); setRevealed(undefined); void refresh(); }}>重新读取</Button>
      </div> : current ? <FsrsCardStage
        key={current.id} active={!templatesOpen && !editing && panel !== 'anki' && panel !== 'curriculum'} card={studyCardFromRow(current)} cardFlipped={flipped} reviewPending={busy}
        onFlip={() => { if (!busy) setRevealed(flipped ? undefined : current); }}
        onReview={rating => { if (flipped && !busy) grade.mutate(rating); }}
      /> : busy ? <p role="status">正在读取卡片…</p> : (
        <div className="space-y-3 rounded-2xl border border-line p-8 text-center">
          <h2 className="text-lg font-semibold">{queue.data?.total ? '当前没有到期卡片' : '这个语种还没有卡片'}</h2>
          {queue.data?.nextDueAtMs && <p>下次复习 · {new Date(queue.data.nextDueAtMs).toLocaleString('zh-CN')}</p>}
          <Button variant="outline" onClick={() => void refresh()}>刷新队列</Button>
        </div>
      )}
      <p className="text-center text-sm text-ink-muted">评分保存在本机学习库。AI 导师、发音和 PDF 试卷导入需连接学习服务。</p>
    </>
  );
}

export function LocalReview({ onReturn }: Navigation) {
  const userId = useUserProfileStore(s => s.profile.userId);
  // An explicit local selection is temporary. Before that, follow SQLite, not the WebView cache.
  const [selected, setSelected] = useState<TrackLanguage>();
  const progress = useDesktopProgress(userId, 'review', selected);
  const language = progress.data?.profile.targetLanguage;
  const failure = usesLocalReview(userId)
    ? progress.error?.message
    : '当前档案需要连接学习服务，无法使用本地复习。';
  return (
    <main className="min-h-dvh bg-surface text-ink">
      <header data-tauri-drag-region className="flex items-center justify-between border-b border-line pl-5">
        LexDistill
        <DesktopWindowControls showDivider={false} />
      </header>
      {!failure && language ? (
        <Tabs value={language} onValueChange={value => setSelected(normalizeTrackLanguage(value))}
          className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-5">
          <LocalQueue key={language} language={language} onReturn={onReturn} progress={progress} />
        </Tabs>
      ) : <div className="m-auto max-w-md space-y-4 p-6">
        {failure ? <p role="alert">{failure}</p> : <p role="status">正在读取学习进度…</p>}
        {progress.isError && <Button disabled={progress.isFetching} onClick={() => void progress.refetch()}>重新读取</Button>}
        {selected && failure && <Button variant="outline" onClick={() => setSelected(undefined)}>返回当前语种</Button>}
        {onReturn && <Button variant="outline" onClick={onReturn}>返回连接页</Button>}
      </div>}
      <UserProfileModal onSaved={() => setSelected(undefined)} />
    </main>
  );
}
