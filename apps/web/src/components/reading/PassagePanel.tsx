import { AnimatePresence, motion } from 'framer-motion';
import {
  Newspaper,
  Sparkles,
  Volume2,
  Square,
  Highlighter,
  CreditCard,
  Languages,
  ExternalLink,
  Bookmark,
  Lightbulb,
} from 'lucide-react';
import { Button, buttonVariants } from '../ui/button.js';
import { Badge } from '../ui/badge.js';
import { cn } from '../../lib/utils.js';
import { sound, speechStudio } from '../../utils/audio.js';
import type { ReadingSession, SelectionAnchor } from './useReadingSession.js';

interface PassagePanelProps {
  session: ReadingSession;
  passageRef: React.RefObject<HTMLDivElement | null>;
  emptyHint: string;
  furiganaEnabled: boolean;
  onToggleFurigana: () => void;
}

/** 篇目来源徽标：结构化 sourceKind 优先，旧数据回退 sourceLabel 推断。 */
function SourceBadges({ session }: { session: ReadingSession }) {
  const activeSet = session.activeSet;
  if (!activeSet || activeSet.origin !== 'news') return null;
  if (activeSet.sourceKind === 'full_text' || activeSet.sourceLabel.includes('原文摘录')) {
    return (
      <Badge variant="outline" className="text-xs border-line-emerald-600o40 text-ink-emerald-800-emerald-300">
        原文摘录
      </Badge>
    );
  }
  if (activeSet.sourceKind === 'rss_summary' || activeSet.sourceLabel.includes('RSS')) {
    return (
      <Badge variant="outline" className="text-xs">
        RSS 摘要
      </Badge>
    );
  }
  if (activeSet.sourceKind === 'offline_template') {
    const label =
      activeSet.fetchStatus === 'timeout'
        ? '超时·模板兜底'
        : activeSet.fetchStatus === 'empty'
          ? '空源·模板兜底'
          : activeSet.fetchStatus === 'network_failed'
            ? '网络失败·模板兜底'
            : '模板兜底';
    const title =
      activeSet.fetchStatus === 'timeout'
        ? '抓取超时，已用合规模板兜底'
        : activeSet.fetchStatus === 'empty'
          ? '新闻源返回为空，已用合规模板兜底'
          : activeSet.fetchStatus === 'network_failed'
            ? '新闻源网络失败，已用合规模板兜底'
            : '新闻源暂不可用，已用合规模板兜底';
    return (
      <Badge
        variant="outline"
        className="text-xs border-line-amber-600o50 text-ink-amber-800-amber-300"
        title={title}
      >
        {label}
      </Badge>
    );
  }
  return null;
}

/** 左侧文章区（纯展示）：篇目信息、划词工具栏、正文、篇目切换。 */
export function PassagePanel({ session, passageRef, emptyHint, furiganaEnabled, onToggleFurigana }: PassagePanelProps) {
  const { activeSet, plainBody, combinedSets, selectionRange } = session;
  if (!activeSet) {
    return (
      <div className="h-full rounded-2xl border border-dashed border-line-amber-900o20-amber-500o20 bg-paper-soft flex flex-col items-center justify-center gap-2 p-8 text-center">
        <Newspaper className="w-8 h-8 text-tone-amber-500o70" />
        <p className="text-sm font-medium text-ink-mute-deep">
          {emptyHint}
        </p>
        <p className="text-xs text-ink-stone-500">
          当前学习轨道暂无篇目 · 可创建本地练习或抓取新闻
        </p>
      </div>
    );
  }
  return (
    <div
      ref={passageRef}
      tabIndex={-1}
      aria-label="阅读原文"
      onMouseUp={session.handleMouseUpPassage}
      onKeyUp={session.handleMouseUpPassage}
      data-manual-lookup="true"
      className="h-full rounded-2xl border border-line-hairline bg-surface flex flex-col overflow-hidden relative focus-visible:outline-focus-ring"
    >
      {/* 划词悬浮快捷栏 */}
      <AnimatePresence>
        {selectionRange && (
          <SelectionToolbar selection={selectionRange} session={session} />
        )}
      </AnimatePresence>

      {/* 顶部篇目信息栏与操作 */}
      <div className="px-4 py-3 border-b border-line-hairline flex flex-wrap items-center gap-2 justify-between bg-surface">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Badge variant={activeSet.origin === 'ai' ? 'amber' : 'emerald'}>
              {activeSet.origin === 'ai' ? '本地练习' : activeSet.sourceKind === 'offline_template' ? '存量模板' : '新闻材料'}
            </Badge>
            <SourceBadges session={session} />
            <Badge variant="secondary" className="font-mono text-xs">
              Lv.{activeSet.difficulty}
            </Badge>
            <Badge variant="outline" className="text-xs">
              {activeSet.language === 'JA' ? '日文' : activeSet.language === 'KO' ? '韩文' : '英文'}
            </Badge>
            <span className="text-xs text-ink-ghost break-words">{activeSet.sourceLabel}</span>
          </div>
          <h3 className="text-xl leading-snug font-semibold tracking-tight text-ink">
            {activeSet.title}
          </h3>
          {(activeSet.sourceKind === 'rss_summary' || activeSet.sourceKind === 'full_text') && activeSet.language === 'JA' && (
            <p className="text-xs text-ink-mute">听读后找出原句，区分有证据的判断和过度推断。</p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* TTS 朗读控制 */}
          <Button
            variant={session.isPlayingAudio ? 'amber' : 'outline'}
            size="sm"
            onClick={session.handleTogglePlayAudio}
            className="text-xs gap-1"
          >
            {session.isPlayingAudio ? (
              <>
                <Square className="w-3.5 h-3.5 animate-pulse text-ink-amber-900-amber-100" />
                停止
              </>
            ) : (
              <>
                <Volume2 className="w-3.5 h-3.5 text-accent-ink-warm" />
                全文朗读
              </>
            )}
          </Button>

          {/* 假名注音开关 (仅日文篇目可见) */}
          {activeSet.language === 'JA' && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onToggleFurigana}
              className={`text-xs gap-1 ${furiganaEnabled ? 'text-tone-amber-700 font-bold' : 'text-ink-stone-400'}`}
              title="切换假名注音辅助"
              aria-pressed={furiganaEnabled}
            >
              <Languages className="w-3.5 h-3.5" />
              注音
            </Button>
          )}

          {activeSet.sourceUrl && /^https?:\/\//i.test(activeSet.sourceUrl) && (
            <a
              href={activeSet.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={activeSet.sourceUrl}
              onClick={() => sound.playClick()}
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'text-xs gap-1')}
            >
              <ExternalLink className="w-3.5 h-3.5" />
              查看原文
            </a>
          )}
        </div>
      </div>

      {/* 篇目列表切换胶囊 */}
      {combinedSets.length > 1 && (
        <div className="px-4 py-2 border-b border-line-stone-200o50-stone-800o50 flex items-center gap-2 overflow-x-auto bg-veil-stone-100o40-stone-900o30">
          <Bookmark className="w-3 h-3 text-ink-stone-400 shrink-0" />
          <span className="text-xs text-ink-stone-400 shrink-0">当前精选：</span>
          <div className="flex items-center gap-1.5 flex-nowrap">
            {combinedSets.map((s) => (
              <button
                key={s.id}
                onClick={() => session.switchToSet(s.id)}
                aria-current={s.id === activeSet.id}
                className={`px-2.5 py-1 rounded-lg text-xs whitespace-nowrap transition-all ${
                  s.id === activeSet.id
                    ? 'bg-tone-amber-600 text-tone-white font-medium shadow-xs'
                    : 'text-ink-faint-soft hover:bg-veil-stone-200o70-stone-800'
                }`}
              >
                {s.review?.due && '待复测 · '}{s.title.slice(0, 14)}…
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 正文呈现区 */}
      <div className="flex-1 overflow-y-auto p-5 sm:p-6 select-text">
        <p className="text-[15px] sm:text-base leading-8 whitespace-pre-wrap font-serif text-ink-soft selection:bg-selection selection:text-selection-ink">
          {plainBody}
        </p>
      </div>

      <div className="px-4 py-2 text-xs text-ink-hint border-t border-line-amber-900o5-amber-500o5 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <Lightbulb className="w-3.5 h-3.5 shrink-0" />
          选中文字可朗读、保存重点或制作记忆卡
          {activeSet.sourceUrl ? ' · 右上角可打开媒体原文核对' : ''}
        </span>
        <span className="shrink-0">共 {plainBody.length} 字符</span>
      </div>
    </div>
  );
}

function SelectionToolbar({ selection, session }: { selection: SelectionAnchor; session: ReadingSession }) {
  const activeSet = session.activeSet;
  if (!activeSet) return null;
  const speak = () => {
    sound.playClick();
    speechStudio.speak(selection.text, { lang: activeSet.language });
  };
  const itemClass = 'h-8 gap-1 rounded-lg px-2 text-xs';
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      style={{ left: selection.x, top: selection.y }}
      className="absolute z-30 flex max-w-[calc(100%-0.75rem)] flex-wrap items-center rounded-xl border border-line bg-surface p-1 shadow-lg"
      role="toolbar"
      aria-label="划词工具"
      onMouseUp={event => event.stopPropagation()}
      onKeyUp={event => event.stopPropagation()}
    >
      <Button size="sm" onClick={session.askAboutSelection} className={itemClass}>
        <Sparkles className="size-3.5" />问助教
      </Button>
      <Button variant="ghost" onClick={speak} className={itemClass}>
        <Volume2 className="size-3.5" />朗读
      </Button>
      <Button variant="ghost" onClick={session.handleLookupSelection} className={itemClass}>
        <Languages className="size-3.5" />查词
      </Button>
      <Button variant="ghost" disabled={session.annotationPending} onClick={session.handleMarkKeyPoint} className={itemClass}>
        <Highlighter className="size-3.5" />标重点
      </Button>
      <Button variant="ghost" disabled={session.cardPending} onClick={session.handleConvertToFlashcard} className={itemClass}>
        <CreditCard className="size-3.5" />转闪卡
      </Button>
    </motion.div>
  );
}
