import React, { useState } from 'react';
import { Flame, ChevronDown, ChevronUp } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/button.js';
import { sound } from '../utils/audio.js';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { useEncounteredTermsQuery, useBackfillEncounteredTermsMutation } from '../queries/encountered-terms.js';

const RECENT_LIMIT = 50;

/** 相遇词热力：查词/收藏中真实见过的词，按相遇次数排序；点词跳生词本。 */
export function EncounteredTermsHeat({ language, offline = false }: { language: TrackLanguage; offline?: boolean }) {
  const setActiveTab = useStudySessionStore((s) => s.setActiveTab);
  const { data, isLoading, isError, refetch } = useEncounteredTermsQuery(language, RECENT_LIMIT);
  const terms = data ?? [];
  const backfill = useBackfillEncounteredTermsMutation(language);
  const [showAll, setShowAll] = useState(false);

  const openCards = () => {
    sound.playClick();
    setActiveTab('CARDS');
  };
  const sortedTerms = [...terms].sort((a, b) => b.exposureCount - a.exposureCount);
  const displayTerms = showAll ? sortedTerms : sortedTerms.slice(0, 16);

  return (
    <div className="bg-paper-soft rounded-2xl p-5 border border-line-accent shadow-sm space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-ink-mute flex items-center gap-2">
          <Flame className="w-4 h-4 text-accent-ink" />
          相遇词热力（{data === undefined ? '—' : terms.length}）
        </h3>
        <span className="text-xs text-ink-stone-400">最多显示最近 {RECENT_LIMIT} 个词，按相遇次数排列{!offline && ' · 点词去生词本'}</span>
      </div>
      {isError && data !== undefined && <p className="text-xs text-ink-faint-soft">相遇词可能不是最新。<Button size="sm" variant="ghost" onClick={() => void refetch()}>重试</Button></p>}
      {isLoading && terms.length === 0 ? (
        <p className="text-xs text-ink-stone-400">加载中…</p>
      ) : isError && data === undefined ? (
        <div className="py-4 px-4 text-center rounded-xl bg-veil-stone-100o50-stone-900o30 border border-dashed border-line-soft space-y-2">
          <p className="text-xs text-ink-rose-600-rose-400">相遇词读取失败。</p>
          <Button size="sm" variant="ghost" onClick={() => void refetch()}>
            重试
          </Button>
        </div>
      ) : terms.length === 0 ? (
        <div className="py-4 px-4 text-center rounded-xl bg-veil-stone-100o50-stone-900o30 border border-dashed border-line-soft space-y-2">
          <p className="text-xs text-ink-ghost">
            还没有相遇词。{offline ? '可以从当前语种的查词历史补入。' : '去生词闪卡查第一个词吧。'}
          </p>
          <div className="flex items-center justify-center gap-2">
            {!offline && <Button
              size="sm"
              onClick={openCards}
              className="text-xs font-semibold"
            >
              去查第一个词 →
            </Button>}
            <Button
              variant="ghost"
              size="sm"
              disabled={backfill.isPending}
              onClick={() => {
                if (offline) return backfill.mutate();
                sound.playClick();
                backfill.mutate(undefined, {
                  onSuccess: (r) => {
                    sound.playCorrect();
                    toast.success(`已点亮 ${r.terms} 个相遇词`);
                  },
                  onError: (e) => {
                    sound.playMistake();
                    toast.error(e instanceof Error ? e.message : '回填失败');
                  },
                });
              }}
              className="text-xs"
              title="以前查过的词，一键倒进热力"
            >
              {backfill.isPending ? '点亮中…' : '从查词历史点亮'}
            </Button>
          </div>
          {offline && backfill.isError && <p role="alert">{backfill.error.message}</p>}
          {offline && backfill.isSuccess && <p role="status">{backfill.data.terms
            ? `已补入 ${backfill.data.terms} 个相遇词。` : '查词历史中没有需要补入的词。'}</p>}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {displayTerms.map(t => {
              const status = { new: '见过', collected: '已收藏', reviewing: '复习中', mastered: '已掌握' }[t.status];
              const title = `${t.headword}${t.reading ? `（${t.reading}）` : ''} · 相遇 ${t.exposureCount} 次 · ${status}`;
              const content = <>
                <span>{t.headword}</span>
                <span className="font-mono text-xs text-accent-ink">×{t.exposureCount}</span>
                {t.status === 'collected' && <span className="size-1.5 rounded-full bg-tone-emerald-500" title="已收藏" />}
              </>;
              const style = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs font-semibold border-line-amber-500o30 bg-wash-amber-500o5 text-ink-mute-deep';
              return offline
                ? <span key={t.termKey} title={title} className={style}>{content}</span>
                : <Button key={t.termKey} title={title} variant="amber" size="sm"
                    aria-label={`${title}，前往生词本`} onClick={openCards} className={style}>
                    {content}
                  </Button>;
            })}
          </div>

          {terms.length > 16 && (
            <div className="flex justify-end pt-1">
              <Button
                variant="link" size="sm"
                onClick={() => {
                  sound.playClick();
                  setShowAll((v) => !v);
                }}
                aria-expanded={showAll}
                className="inline-flex items-center gap-1 text-xs font-semibold text-accent-ink hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <span>{showAll ? '收起部分' : `展开全部 ${terms.length} 个词`}</span>
                {showAll ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
