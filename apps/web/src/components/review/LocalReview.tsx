import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { CardReviewRating, Flashcard } from '@lexdistill/protocol';
import { normalizeTrackLanguage, type TrackLanguage } from '../../learning/learning-shell.js';
import { localCards, localGrade, usesLocalReview } from '../../platform/local-review.js';
import { studyCardFromRow } from '../../queries/cards-mistakes-questions.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { DesktopWindowControls } from '../DesktopWindowControls.js';
import { FsrsCardStage } from '../FsrsCardStage.js';
import { Button } from '../ui/button.js';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs.js';

function LocalQueue({ language, onReturn }: { language: TrackLanguage; onReturn?: (() => void) | undefined }) {
  const [revealed, setRevealed] = useState<Flashcard>();
  const queue = useQuery({
    queryKey: ['desktop', 'local-review', language],
    queryFn: () => localCards(language, true),
    networkMode: 'always',
    staleTime: 0,
    retry: false,
    refetchInterval: query => {
      const page = query.state.data;
      if (!page?.nextDueAtMs || page.dueCount || query.state.error) return false;
      return Math.max(1000, Math.min(2_147_483_647, page.nextDueAtMs - Date.now()));
    },
  });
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
      await queue.refetch();
    },
  });
  const busy = grade.isPending || queue.isFetching;
  const failure = grade.error ?? queue.error;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">本地复习</h1>
        {onReturn && <Button variant="outline" disabled={busy} onClick={onReturn}>返回连接页</Button>}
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
      {failure ? <div className="space-y-4 rounded-2xl border border-line p-6 text-center">
        <p role="alert">{failure.message}</p>
        <Button disabled={busy} onClick={() => { grade.reset(); setRevealed(undefined); void queue.refetch(); }}>重新读取</Button>
      </div> : current ? <FsrsCardStage
        key={current.id} card={studyCardFromRow(current)} cardFlipped={flipped} reviewPending={busy}
        onFlip={() => { if (!busy) setRevealed(flipped ? undefined : current); }}
        onReview={rating => { if (flipped && !busy) grade.mutate(rating); }}
      /> : busy ? <p role="status">正在读取卡片…</p> : (
        <div className="space-y-3 rounded-2xl border border-line p-8 text-center">
          <h2 className="text-lg font-semibold">{queue.data?.total ? '当前没有到期卡片' : '这个语种还没有卡片'}</h2>
          {queue.data?.nextDueAtMs && <p>下次复习 · {new Date(queue.data.nextDueAtMs).toLocaleString('zh-CN')}</p>}
          <Button variant="outline" onClick={() => void queue.refetch()}>刷新队列</Button>
        </div>
      )}
      <p className="text-center text-sm text-ink-muted">评分保存在本机学习库。AI 导师、发音和导入需连接学习服务。</p>
    </>
  );
}

export function LocalReview({ onReturn }: { onReturn?: (() => void) | undefined }) {
  const profile = useUserProfileStore(s => s.profile);
  const [language, setLanguage] = useState(() => normalizeTrackLanguage(profile.targetLanguage));
  return (
    <main className="min-h-dvh bg-surface text-ink">
      <header data-tauri-drag-region className="flex items-center justify-between border-b border-line pl-5">
        LexDistill
        <DesktopWindowControls showDivider={false} />
      </header>
      {usesLocalReview(profile.userId) ? (
        <Tabs value={language} onValueChange={value => setLanguage(normalizeTrackLanguage(value))}
          className="mx-auto flex max-w-3xl flex-col gap-5 px-6 py-8">
          <LocalQueue key={language} language={language} onReturn={onReturn} />
        </Tabs>
      ) : <div className="m-auto max-w-md space-y-4 p-6">
        <p role="alert">当前档案需要连接学习服务，无法使用本地复习。</p>
        {onReturn && <Button onClick={onReturn}>返回连接页</Button>}
      </div>}
    </main>
  );
}
