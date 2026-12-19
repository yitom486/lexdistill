import { useState } from 'react';
import { ArrowRight, BookOpen, Check, Layers, Plus, RefreshCw } from 'lucide-react';
import { scheduleNextReview, initFsrsState } from '@lexdistill/learner-core';
import type { CardReviewRating } from '@lexdistill/protocol';
import { Button } from '../components/ui/button.js';
import { Badge } from '../components/ui/badge.js';
import { Progress } from '../components/ui/progress.js';
import { AddCard } from './AddCard.js';
import { rate, type ScheduledCard } from './deck.js';
import { useDeck } from './useDeck.js';

const grades = [
  ['AGAIN', '重来'], ['HARD', '困难'], ['GOOD', '良好'], ['EASY', '简单'],
] satisfies [CardReviewRating, string][];

function interval(card: ScheduledCard, rating: CardReviewRating, now: Date) {
  const after = scheduleNextReview(card.state ?? initFsrsState(now), rating, now);
  const minutes = Math.max(1, Math.round((Date.parse(after.dueAt) - now.getTime()) / 60000));
  if (minutes >= 1440) return Math.round(minutes / 1440) + ' 天';
  if (minutes >= 60) return Math.round(minutes / 60) + ' 小时';
  return minutes + ' 分钟';
}

function ReviewCard({ card, pending, onRate }: {
  card: ScheduledCard;
  pending: boolean;
  onRate: (grade: CardReviewRating) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const now = new Date();
  const lang = card.language === 'ja' ? '日语' : card.language === 'en' ? '英语' : '我的卡片';
  return (
    <>
      <article className="my-6 flex min-h-64 flex-1 flex-col rounded-3xl border border-line bg-surface p-6 shadow-sm">
        <div className="flex items-center justify-between text-xs text-ink-muted">
          <Badge variant="outline" className="gap-1.5 rounded-full bg-selection px-3 py-1.5 text-xs text-selection-ink">
            <BookOpen size={14} />{lang}
          </Badge>
          {card.revision ? '复习卡' : '新卡'}
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center">
          <h2 lang={card.language ?? undefined} className="w-full text-4xl font-semibold leading-snug [overflow-wrap:anywhere]">{card.front}</h2>
          {revealed && card.reading && <p className="text-base text-ink-muted">{card.reading}</p>}
          {revealed && <p aria-live="polite" className="w-full whitespace-pre-wrap text-xl text-action [overflow-wrap:anywhere]">{card.back}</p>}
        </div>
        {revealed && card.example && <div className="space-y-1 rounded-2xl bg-paper p-4">
          <p lang={card.language ?? undefined}>{card.example}</p>
          <p className="text-sm text-ink-muted">{card.translation}</p>
        </div>}
      </article>
      {revealed ? <section aria-label="回忆难度" className="space-y-3">
        <p className="text-center text-xs text-ink-muted">选择回忆难度，下方为预计复习间隔</p>
        <div className="grid grid-cols-4 gap-2">
          {grades.map(([rating, label]) => (
            <Button key={rating} variant={rating === 'GOOD' ? 'default' : 'outline'}
              className="h-16 flex-col gap-1 px-1 text-sm" disabled={pending} onClick={() => onRate(rating)}>
              {label}<span className="text-xs font-normal">{interval(card, rating, now)}</span>
            </Button>
          ))}
        </div>
      </section> : <Button size="lg" className="h-14 w-full text-base" disabled={pending} onClick={() => setRevealed(true)}>
        查看答案 <ArrowRight size={18} />
      </Button>}
    </>
  );
}

export function Review() {
  const { query, queue, save } = useDeck();
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(false);
  const card = queue.due[0];
  if (query.isError || save.isError) return <section role="alert" className="my-auto space-y-4">
    <p>{query.isError ? '无法读取本机卡片，已有记录未被重置。' : '保存结果尚未确认，请重新读取卡片。'}</p>
    <Button onClick={() => { save.reset(); setAdding(false); void query.refetch(); }}><RefreshCw size={16} />重新读取</Button>
  </section>;
  if (!query.data || query.isFetching) return <p role="status" className="m-auto text-ink-muted">正在读取本机卡片…</p>;
  if (adding) return <AddCard pending={save.isPending} onCancel={() => setAdding(false)}
    onAdd={item => save.mutate({ kind: 'add', card: item }, {
      onSuccess: () => { setAdding(false); setAdded(true); },
    })} />;
  const total = query.data.length;
  return (
    <>
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-lg font-semibold tracking-tight text-action">
          <Layers size={22} />LexDistill
        </div>
        <Button variant="outline" className="h-11 rounded-full" onClick={() => { setAdding(true); setAdded(false); }}>
          <Plus size={16} />添加卡片
        </Button>
      </header>
      <section className="mt-8 space-y-3">
        <div className="flex items-baseline justify-between">
          <h1 className="text-2xl font-semibold">本机复习</h1>
          <span className="text-sm tabular-nums text-ink-muted">待学 {queue.due.length} / {total}</span>
        </div>
        <Progress aria-label="当前无需复习的卡片" value={total - queue.due.length} max={total} indicatorClassName="bg-action" />
        {added && <p role="status" className="text-sm text-action">已保存到本机</p>}
      </section>
      {card ? <ReviewCard key={card.id + ':' + card.revision} card={card} pending={save.isPending}
        onRate={rating => {
          setAdded(false);
          save.mutate({ kind: 'rate', review: rate(card, rating, Date.now()) });
        }} /> :
        <section className="my-auto space-y-4 py-12 text-center">
          <Check className="mx-auto rounded-full bg-selection p-3 text-action" size={52} />
          <h2 className="text-xl font-semibold">当前卡片已完成</h2>
          {queue.next !== null && <p className="text-sm text-ink-muted">下一次复习 · {new Date(queue.next).toLocaleString('zh-CN', {
            month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
          })}</p>}
        </section>}
    </>
  );
}
