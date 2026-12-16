import React, { useCallback, useRef, useState } from 'react';
import { cn } from '../../lib/utils.js';

export interface ResizableSplitPaneProps {
  left: React.ReactNode;
  right: React.ReactNode;
  /** 左侧占比 0.2–0.8 */
  ratio: number;
  onRatioChange: (ratio: number) => void;
  minRatio?: number;
  maxRatio?: number;
  className?: string;
  /** 工作台挂载时允许全局 [ / ]（输入框内除外） */
  enableBracketShortcuts?: boolean;
}

/**
 * 左右可拖拽分栏（阅读：文章 | 题目）。
 * 键盘：聚焦分隔条后 ArrowLeft/Right、[ / ] 微调；Home / End 到边界。
 * 按内容区宽度切换布局，保留同一份文章与答题组件。
 */
export function ResizableSplitPane({
  left,
  right,
  ratio,
  onRatioChange,
  minRatio = 0.28,
  maxRatio = 0.72,
  className,
  /** 工作台挂载时允许全局 [ / ]（输入框内除外） */
  enableBracketShortcuts = false,
}: ResizableSplitPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const [dragging, setDragging] = useState(false);

  const clamp = useCallback(
    (value: number) => Math.min(maxRatio, Math.max(minRatio, value)),
    [minRatio, maxRatio]
  );

  const nudge = useCallback(
    (delta: number) => {
      onRatioChange(clamp(ratio + delta));
    },
    [clamp, onRatioChange, ratio]
  );

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      onRatioChange(clamp((clientX - rect.left) / rect.width));
    },
    [clamp, onRatioChange]
  );

  const endDrag = (target: HTMLElement, pointerId: number) => {
    draggingRef.current = false;
    setDragging(false);
    try {
      target.releasePointerCapture(pointerId);
    } catch {
      /* ignore */
    }
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    draggingRef.current = true;
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientX(e.clientX);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromClientX(e.clientX);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.05 : 0.02;
    if (e.key === 'ArrowLeft' || e.key === '[') {
      e.preventDefault();
      nudge(-step);
    } else if (e.key === 'ArrowRight' || e.key === ']') {
      e.preventDefault();
      nudge(step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      onRatioChange(minRatio);
    } else if (e.key === 'End') {
      e.preventDefault();
      onRatioChange(maxRatio);
    }
  };

  React.useEffect(() => {
    if (!enableBracketShortcuts) return;
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t) {
        const tag = t.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable) {
          return;
        }
      }
      const step = e.shiftKey ? 0.05 : 0.02;
      if (e.key === '[') {
        e.preventDefault();
        nudge(-step);
      } else if (e.key === ']') {
        e.preventDefault();
        nudge(step);
      }
    };
    window.addEventListener('keydown', onWindowKey);
    return () => window.removeEventListener('keydown', onWindowKey);
  }, [enableBracketShortcuts, nudge]);

  const leftPct = `${(ratio * 100).toFixed(2)}%`;

  return (
    <div className={cn('@container/reader w-full', className)}>
      <div
        ref={containerRef}
        className="flex min-h-[32rem] w-full flex-col items-stretch gap-4 @min-[46rem]/reader:flex-row @min-[46rem]/reader:gap-0"
        style={{ '--reader-left': leftPct } as React.CSSProperties}
      >
        <div className="flex min-h-64 min-w-0 flex-col overflow-hidden @min-[46rem]/reader:flex-[0_0_var(--reader-left)]">
          {left}
        </div>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-valuenow={Math.round(ratio * 100)}
          aria-valuemin={Math.round(minRatio * 100)}
          aria-valuemax={Math.round(maxRatio * 100)}
          aria-label="调整文章与题目区域宽度，可用 [ ] 或左右方向键微调"
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endDrag(e.currentTarget, e.pointerId)}
          onPointerCancel={(e) => endDrag(e.currentTarget, e.pointerId)}
          className={cn(
            'hidden w-3 shrink-0 cursor-col-resize @min-[46rem]/reader:flex items-stretch justify-center group touch-none select-none',
            'outline-none focus-visible:ring-2 focus-visible:ring-tone-amber-500o40 rounded-sm'
          )}
        >
          <div
            className={cn(
              'w-px self-stretch my-3 rounded-full transition-[width,background-color]',
              dragging
                ? 'w-0.5 bg-tone-amber-500'
                : 'bg-line-stone-300-stone-700 group-hover:w-0.5 group-hover:bg-tone-amber-500o80'
            )}
          />
        </div>

        <div className="min-h-56 min-w-0 @min-[46rem]/reader:flex-1 overflow-hidden flex flex-col">{right}</div>
      </div>
    </div>
  );
}
