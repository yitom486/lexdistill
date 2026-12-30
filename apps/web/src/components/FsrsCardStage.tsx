import React, { useEffect, useMemo } from 'react';
import { Sparkles, BookOpen, Lightbulb } from 'lucide-react';
import type { CardReviewRating } from '@lexdistill/protocol';
import { buildCardContext, renderCard } from '@lexdistill/flashcards/render';
import type { AnkiCardFormatInfo } from '../queries/anki-queries.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { UnifiedTtsPlayer } from './UnifiedTtsPlayer.js';
import { buildReviewCardDoc, studyCardToSourceEntry } from '../lib/review-card.js';
import { cn } from '../lib/utils.js';
import type { SupportedLanguage } from '../utils/audio.js';
import type { StudyCardItem } from '../models/learning.js';
import { FsrsCardBack } from './FsrsCardBack.js';

interface FsrsCardStageProps {
  card: StudyCardItem;
  cardSpeechLang?: SupportedLanguage | undefined;
  reviewFormat?: AnkiCardFormatInfo | undefined;
  cardFlipped: boolean;
  onFlip: () => void;
  onReview: (rating: CardReviewRating) => void;
  onAskAi?: () => void;
  onOpenDict?: () => void;
  onToggleDeepStudy?: () => void;
  isDeepStudyOpen?: boolean;
  active?: boolean;
  reviewPending?: boolean;
}

/**
 * 沉浸式 FSRS 3D 翻转卡片舞台：
 * 正面发音/读音/用法提点，背面释义/搭配/例句与 4 档评级，支持 AI 讲透、词典及深学联动。
 */
export function FsrsCardStage({
  card,
  cardSpeechLang,
  reviewFormat,
  cardFlipped,
  onFlip,
  onReview,
  onAskAi,
  onOpenDict,
  onToggleDeepStudy,
  isDeepStudyOpen,
  active = true,
  reviewPending = false,
}: FsrsCardStageProps) {
  const isCustomFormat = Boolean(reviewFormat && reviewFormat.id !== 'study-basic');
  const renderedReview = useMemo(() => {
    if (!card || !reviewFormat || !isCustomFormat) return null;
    const ctx = buildCardContext(studyCardToSourceEntry(card));
    const rendered = renderCard(reviewFormat, ctx);
    return {
      frontDoc: buildReviewCardDoc(reviewFormat.css, rendered.frontHtml),
      backDoc: buildReviewCardDoc(reviewFormat.css, rendered.backHtml),
    };
  }, [card, reviewFormat, isCustomFormat]);

  useEffect(() => {
    if (!active || reviewPending) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (typeof target?.closest === 'function' && target.closest('input,textarea,button,a,select,[role="dialog"],[role="combobox"],[contenteditable="true"]')) return;
      // 卡片自身聚焦时走元素级处理（Enter/Space），避免与全局翻卡重复触发
      if (typeof target?.closest === 'function' && target.closest('.fsrs-card-stage')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        onFlip();
        return;
      }
      if (cardFlipped) {
        const ratingMap: Record<string, CardReviewRating> = { '1': 'AGAIN', '2': 'HARD', '3': 'GOOD', '4': 'EASY' };
        if (ratingMap[e.key]) {
          e.preventDefault();
          onReview(ratingMap[e.key]!);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [active, reviewPending, cardFlipped, onFlip, onReview]);

  const handleStageKeyDown = (e: React.KeyboardEvent) => {
    if (!active || reviewPending || e.target !== e.currentTarget || e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onFlip();
      return;
    }
    // 聚焦卡片时数字键同样评级（全局监听会跳过卡片内部目标，此处补上）
    if (cardFlipped) {
      const ratingMap: Record<string, CardReviewRating> = { '1': 'AGAIN', '2': 'HARD', '3': 'GOOD', '4': 'EASY' };
      if (ratingMap[e.key]) {
        e.preventDefault();
        onReview(ratingMap[e.key]!);
      }
    }
  };

  return (
    <div
      onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        onFlip();
      }}
      onKeyDown={handleStageKeyDown}
      tabIndex={0}
      className="fsrs-card-stage min-h-115 cursor-pointer select-none rounded-3xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      role="region"
      aria-label="闪卡卡片（聚焦后按回车或空格翻卡）"
    >
      <div className="fsrs-card-viewport surface-card relative min-h-115 w-full overflow-hidden rounded-3xl transition-colors">
        <div
          className="fsrs-card-rotor relative min-h-115 w-full transform-style-3d"
          style={{
            transform: cardFlipped ? 'rotateY(180deg)' : 'none',
            transition: 'transform var(--motion-card-flip-duration) cubic-bezier(0.3, 1.25, 0.5, 1)',
            transformOrigin: 'center center',
          }}
        >
          {/* 正面 */}
          <div
            aria-hidden={cardFlipped}
            inert={cardFlipped}
            className={cn(
              'fsrs-card-face shadow-inner-hi absolute inset-0 overflow-y-auto rounded-3xl p-7',
              cardFlipped ? 'pointer-events-none' : 'pointer-events-auto'
            )}
          >
            <div className="flex min-h-full flex-col justify-between space-y-5">
              <div className="flex items-center justify-between gap-2 border-b border-line-hairline pb-2.5">
                <Badge variant="outline" className="border-transparent bg-selection text-selection-ink">
                  {card.tag} · {card.pos}
                </Badge>
                <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                  {onOpenDict && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs gap-1 text-ink-ghost hover:text-ink"
                      onClick={onOpenDict}
                      title="查完整离线词典条目"
                    >
                      <BookOpen className="w-3 h-3" />
                      查词典
                    </Button>
                  )}
                  {onAskAi && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-6 px-2 text-xs gap-1"
                      onClick={onAskAi}
                      title="呼出 AI 导师讲透用法"
                    >
                      <Sparkles className="w-3 h-3 text-accent-ink-warm" />
                      问 AI 讲透
                    </Button>
                  )}
                  <span className="text-xs text-ink-muted tabular-nums">
                    稳定度 {card.stability} 天 · 已复习 {card.reps} 次
                  </span>
                </div>
              </div>

              <div className="text-center py-4 flex flex-col items-center">
                {renderedReview ? (
                  <iframe
                    key={`front-${card.id}`}
                    title="卡片正面"
                    sandbox=""
                    srcDoc={renderedReview.frontDoc}
                    className="block h-55 w-full shrink-0 rounded-2xl border-0 bg-surface-abyss"
                  />
                ) : (
                  <>
                    <h2 className="max-w-full text-4xl sm:text-5xl font-bold font-serif text-ink tracking-wide [overflow-wrap:anywhere]">
                      {card.frontWord}
                    </h2>
                    {card.reading && (
                      <p className="text-lg text-accent-ink-warm font-mono mt-2 font-medium">
                        {card.reading}
                      </p>
                    )}
                    <div className="mt-4 inline-flex max-w-md items-center gap-1.5 rounded-xl bg-surface-dim px-3.5 py-2 text-xs text-ink-muted">
                      <Lightbulb className="size-4 text-accent-ink shrink-0" />
                      <span className="shrink-0 font-semibold text-ink-soft">用法提点</span>
                      <span>
                        {card.pos.includes('サ変')
                          ? '可接「する」作动词（約束する）；修饰名词用「の」'
                          : card.note || `词性为「${card.pos}」，注意语境搭配`}
                      </span>
                    </div>
                  </>
                )}
                {cardSpeechLang && <div className="mt-4" onClick={(e) => e.stopPropagation()}>
                  <UnifiedTtsPlayer
                    variant="button"
                    text={card.frontWord}
                    lang={cardSpeechLang}
                    label="听发音"
                  />
                </div>}
              </div>

              <div className="flex justify-center">
                <Button type="button" disabled={reviewPending} className="h-10 gap-4 px-6 text-sm">
                  查看释义
                  <kbd aria-hidden className="rounded border border-current/40 px-1.5 py-0.5 font-mono text-xs">Space</kbd>
                </Button>
              </div>
            </div>
          </div>

          {/* 背面 */}
          <FsrsCardBack
            key={card.id}
            card={card}
            cardSpeechLang={cardSpeechLang}
            renderedReview={renderedReview}
            cardFlipped={cardFlipped}
            onReview={onReview}
            onAskAi={onAskAi}
            onOpenDict={onOpenDict}
            onToggleDeepStudy={onToggleDeepStudy}
            isDeepStudyOpen={isDeepStudyOpen}
            reviewPending={reviewPending}
          />
        </div>
      </div>
    </div>
  );
}
