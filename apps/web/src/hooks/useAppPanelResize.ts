import { useRef, useSyncExternalStore, type PointerEvent, type KeyboardEvent } from 'react';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';

function subscribe(onResize: () => void) {
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}

// 对齐工作台 lg 断点。仅在交互时改写偏好，临时缩小窗口不会丢失原宽度。
function availableWidth() {
  const width = window.innerWidth;
  const docked = window.matchMedia?.('(min-width: 64rem)').matches ?? width >= 1024;
  return Math.min(960, docked ? Math.floor(width * 0.42) : width);
}

function useResize(saved: number, setWidth: (width: number) => void, max: number) {
  const min = Math.min(max, 320);
  const clamp = (value: number) => Math.min(max, Math.max(min, value));
  const width = clamp(saved);
  const drag = useRef<{ pointer: number; startX: number; width: number } | null>(null);
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return {
    width,
    handle: {
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': width,
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, startX: event.clientX, width };
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const origin = drag.current;
        if (origin?.pointer === event.pointerId) setWidth(clamp(origin.width + origin.startX - event.clientX));
      },
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
      onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        setWidth(clamp(width + (event.key === 'ArrowLeft' ? 24 : -24)));
      },
    },
  };
}

export type PanelResize = ReturnType<typeof useResize>;

export function useAppPanelResize() {
  const max = useSyncExternalStore(subscribe, availableWidth, () => 960);
  const coach = useResize(usePreferencesStore(s => s.coachPanelWidthPx), usePreferencesStore(s => s.setCoachPanelWidthPx), max);
  const tutor = useResize(usePreferencesStore(s => s.tutorPanelWidthPx), usePreferencesStore(s => s.setTutorPanelWidthPx), max);
  return { coach, tutor };
}
