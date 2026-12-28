import React, { useState } from 'react';
import { Inbox, Layers } from 'lucide-react';
import { normalizeTrackLanguage, type TrackLanguage } from '../learning/learning-shell.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { usePracticeCollectionsQuery, usePracticeItemsQuery, usePracticeItemsToCardsMutation } from '../queries/practice-collect.js';
import { humanizeCollectionTitle } from '../utils/collection-titles.js';

type Scope = { userId: string; language: TrackLanguage };

export function PracticeQueueToCardsPanel({ hideWhenEmpty = false, language }: {
  hideWhenEmpty?: boolean; language?: TrackLanguage;
} = {}) {
  const profile = useUserProfileStore(s => s.profile);
  const userId = profile.userId || DEFAULT_USER_ID;
  const track = language ?? normalizeTrackLanguage(profile.targetLanguage);
  return <Queue key={JSON.stringify([userId, track])} userId={userId} language={track} hideWhenEmpty={hideWhenEmpty} />;
}

function Queue({ userId, language, hideWhenEmpty }: Scope & { hideWhenEmpty: boolean }) {
  const query = usePracticeCollectionsQuery(userId, language);
  const collections = query.data ?? [];
  const [chosen, setChosen] = useState<string>();
  const active = collections.find(row => row.id === chosen) ?? collections[0];

  if (hideWhenEmpty && query.isSuccess && !active) return null;
  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <div className="flex items-center gap-2">
        <Inbox className="size-4 text-accent-ink-warm" />
        <h4 className="text-sm font-semibold text-ink">练习队列</h4>
        <Badge variant="outline">手动转卡</Badge>
      </div>
      <p className="text-xs text-ink-muted">勾选练习条目后，点击「转入复习」生成闪卡。每次最多 50 张。</p>
      {query.isError ? (
        <div role="alert">
          练习集合读取失败。{query.error.message}
          <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>重新读取</Button>
        </div>
      ) : query.isPending ? (
        <p role="status">加载练习集合…</p>
      ) : !active ? (
        <p className="text-sm text-ink-muted">暂无练习队列。保存的练习会出现在这里。</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {collections.map(row => (
              <Button key={row.id} size="sm" className="max-w-full" aria-pressed={active.id === row.id}
                variant={active.id === row.id ? 'default' : 'outline'} onClick={() => setChosen(row.id)}>
                <span className="truncate">{humanizeCollectionTitle(row.title)}</span>
              </Button>
            ))}
          </div>
          <PracticeSelection key={active.id} collectionId={active.id} userId={userId} language={language} />
        </>
      )}
    </section>
  );
}

function PracticeSelection({ collectionId, userId, language }: Scope & { collectionId: string }) {
  const query = usePracticeItemsQuery(collectionId, userId, language);
  const toCards = usePracticeItemsToCardsMutation(userId, language);
  const [selected, setSelected] = useState<string[]>([]);
  const items = query.data ?? [];
  const ids = items.map(row => row.id);
  const current = ids.filter(id => selected.includes(id));
  const result = toCards.data;
  const busy = toCards.isPending;
  const select = (next: string[]) => {
    toCards.reset();
    setSelected(next);
  };

  if (query.isError) return (
    <div role="alert">
      练习条目读取失败。{query.error.message}
      <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>重新读取</Button>
    </div>
  );
  if (query.isPending) return <p role="status">加载条目…</p>;
  if (!items.length) return <p className="text-sm text-ink-muted">该集合暂无条目。</p>;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" disabled={busy}
          onClick={() => select(current.length === ids.length ? [] : ids)}>
          {current.length === ids.length ? '取消全选' : '全选本集合'}
        </Button>
        <span className="text-xs text-ink-muted">{items.length} 条</span>
        <Button size="sm" disabled={!current.length || busy || query.isFetching}
          onClick={() => toCards.mutate({ collectionId, itemIds: current }, { onSuccess: () => setSelected([]) })}>
          <Layers className="size-4" />
          {busy ? '转入中…' : '转入复习'}{current.length > 0 && ` (${current.length})`}
        </Button>
      </div>
      {toCards.error && <p role="alert">{toCards.error.message}</p>}
      {result && <p role="status" className="text-sm text-ink">
        已转入 {result.createdCount} 张 FSRS 闪卡
        {result.skippedItemIds.length > 0 && `，跳过 ${result.skippedItemIds.length} 条已转入或不可用的练习。`}
      </p>}
      <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
        {items.map(({ id, question }) => (
          <li key={id}>
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line px-2.5 py-2 hover:bg-surface-dim">
              <input type="checkbox" disabled={busy} checked={current.includes(id)}
                onChange={event => select(event.target.checked ? [...current, id] : current.filter(key => key !== id))} />
              <span className="line-clamp-2 min-w-0 text-xs leading-snug text-ink-soft">
                {question.content?.trim() || question.prompt?.trim() || id}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}
