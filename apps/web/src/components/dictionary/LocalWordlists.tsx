import type { TrackLanguage } from '../../learning/learning-shell.js';
import { useDictionaryStudy } from '../../hooks/useDictionaryStudy.js';
import { DEFAULT_USER_ID } from '../../queries/query-keys.js';
import { useDailyPickMutation } from '../../queries/vocabulary.js';
import { useWordlistsQuery } from '../../queries/wordlists.js';
import { Button } from '../ui/button.js';

export function LocalWordlists({ language, dailyGoal }: { language: TrackLanguage; dailyGoal: number }) {
  const pick = useDailyPickMutation(DEFAULT_USER_ID);
  const lists = useWordlistsQuery(DEFAULT_USER_ID, language);
  const { collect, markStudied } = useDictionaryStudy(language, DEFAULT_USER_ID);
  const busy = pick.isPending || collect.isPending || markStudied.isPending || lists.isFetching || lists.isError;
  const groups = lists.data ?? [];
  return (
    <section aria-label="本机单词表" className="space-y-4 rounded-2xl border border-line p-4">
      {lists.isLoading && <p role="status">正在读取单词表…</p>}
      {lists.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>单词表读取失败。{lists.error.message}{lists.data && '显示上次读取的词表，可能不是最新。'}</span>
          <Button variant="outline" size="sm" disabled={lists.isFetching} onClick={() => void lists.refetch()}>
            重新读取词表
          </Button>
        </div>
      )}
      {groups.map(group => {
        const active = pick.variables?.bankId === group.id;
        const batch = active ? pick.data : undefined;
        // Keep the selected order but read updated card state after collection or study.
        const byId = new Map(group.words.map(word => [word.entryId, word]));
        const words = batch ? batch.words.flatMap(word => byId.get(word.entryId) ?? []) : group.words;
        const start = (order: 'sequential' | 'random') =>
          pick.mutate({ lang: language, bankId: group.id, count: dailyGoal, order });
        return (
          <div key={group.id} className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-medium">{group.title}</h2>
              <span role="status" className="text-xs text-ink-muted">
                {group.words.filter(w => w.collected).length}/{group.words.length} 已收 · {' '}
                {group.words.filter(w => w.studied).length}/{group.words.length} 已讲透
              </span>
            </div>
            <p className="text-sm text-ink-muted">
              {language === 'ja' ? group.subtitle : '先将单词加入生词本，学懂后再标记讲透。'}
            </p>
            {group.words.length === 0 && <p role="status">暂无内置单词，请先用完整模式初始化词库。</p>}
            {group.words.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                {dailyGoal > 0 ? (
                  <>
                    <span>每轮最多 {dailyGoal} 词</span>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => start('sequential')}>顺序抽取</Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => start('random')}>随机抽取</Button>
                  </>
                ) : <span>今日设置为只复习，不抽取新词。</span>}
                {batch && <Button size="sm" variant="link" onClick={() => pick.reset()}>查看全部</Button>}
              </div>
            )}
            {active && pick.isPending && <p role="status">正在选词…</p>}
            {active && pick.isError && <p role="alert">{pick.error.message}</p>}
            {batch && <p role="status" className="text-sm text-ink-muted">
              {words.length !== batch.words.length ? '词表已变化，请重新抽取。'
                : words.length ? `本轮 ${words.length} 词` : '本轮没有符合条件的词，请检查词汇等级筛选。'}
            </p>}
            <ol className="max-h-80 divide-y divide-line overflow-y-auto pr-3">
              {words.map(({ entryId, headword, meanings, reading, studied, cardId }) => (
                <li key={entryId} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <div className="min-w-0 flex-1 break-words">
                    <strong>{headword}</strong>{reading && reading !== headword && <span className="ml-2">{reading}</span>}
                    <p className="text-ink-muted">{meanings.join('；') || '暂无释义'}</p>
                  </div>
                  {studied ? <span className="text-xs text-accent-ink">已讲透</span> : cardId ? (
                    <Button variant="outline" size="sm" aria-label={`我已学懂，标记讲透 ${headword}`} disabled={busy} onClick={() => markStudied.mutate(cardId)}>
                      我已学懂，标记讲透
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" aria-label={`加入生词本 ${headword}`} disabled={busy} onClick={() => collect.mutate(entryId)}>
                      加入生词本
                    </Button>
                  )}
                  {collect.isError && collect.variables === entryId && <p role="alert">{collect.error.message}</p>}
                  {markStudied.isError && markStudied.variables === cardId && <p role="alert">{markStudied.error.message}</p>}
                </li>
              ))}
            </ol>
          </div>
        );
      })}
    </section>
  );
}
