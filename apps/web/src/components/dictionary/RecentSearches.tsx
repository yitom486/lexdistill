import type { TrackLanguage } from '../../learning/learning-shell.js';
import { useDictionaryHistoryQuery } from '../../queries/encountered-terms.js';
import { Button } from '../ui/button.js';

interface Props {
  language: TrackLanguage;
  onSelect?: (query: string) => void;
}

export function RecentSearches({ language, onSelect }: Props) {
  const { data, isPending, isError, refetch } = useDictionaryHistoryQuery(language);
  if (onSelect && !isError && !isPending && !data?.length) return null;
  return (
    <section aria-label="最近查词" className={onSelect ? 'mt-2' : 'space-y-3 rounded-2xl border border-line p-5'}>
      {!onSelect && <h2 className="text-sm font-semibold">最近查词</h2>}
      {isPending && <p role="status" className="text-xs text-ink-muted">正在读取查词记录…</p>}
      {isError && (
        <div role="alert" className="flex items-center gap-2 text-xs text-ink-muted">
          {data ? '查词记录可能不是最新。' : '查词记录读取失败。'}
          <Button type="button" variant="ghost" size="sm" onClick={() => void refetch()}>重试</Button>
        </div>
      )}
      {!isError && data?.length === 0 && <p className="text-sm text-ink-muted">暂无查词记录。</p>}
      {data && data.length > 0 && (
        <ul className={onSelect ? 'flex flex-wrap gap-1.5' : 'divide-y divide-line'}>
          {data.map(item => (
            <li key={item.query} className={onSelect ? 'max-w-full' : 'flex items-center justify-between gap-4 py-2 text-sm'}>
              {onSelect ? (
                <Button type="button" variant="outline" size="sm" className="max-w-full rounded-full"
                  title={`最近查过（${item.hitCount} 条结果）`} onClick={() => onSelect(item.query)}>
                  <span className="truncate">{item.query}</span>
                </Button>
              ) : (
                <>
                  <span className="break-all">{item.query}</span>
                  <span className="shrink-0 text-xs tabular-nums text-ink-muted">{item.hitCount} 条结果</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
