import { useCallback, useRef } from 'react';
import type { PointerEvent } from 'react';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';

const COACH_WIDTH_MIN = 320;
const COACH_WIDTH_MAX = 960;

export function useAppPanelResize() {
  const coachPanelWidthPx = usePreferencesStore((s) => s.coachPanelWidthPx);
  const setCoachPanelWidthPx = usePreferencesStore((s) => s.setCoachPanelWidthPx);
  const tutorPanelWidthPx = usePreferencesStore((s) => s.tutorPanelWidthPx);
  const setTutorPanelWidthPx = usePreferencesStore((s) => s.setTutorPanelWidthPx);
  const coachResizeRef = useRef(false);
  const tutorResizeRef = useRef(false);

  const onCoachResizePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      coachResizeRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    []
  );

  const onCoachResizePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!coachResizeRef.current) return;
      const next = window.innerWidth - e.clientX - 12;
      const max = Math.min(COACH_WIDTH_MAX, window.innerWidth - 24);
      setCoachPanelWidthPx(Math.min(max, Math.max(COACH_WIDTH_MIN, next)));
    },
    [setCoachPanelWidthPx]
  );

  const onCoachResizePointerUp = useCallback((e: PointerEvent<HTMLDivElement>) => {
    coachResizeRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }, []);

  const onTutorResizePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      tutorResizeRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    []
  );

  const onTutorResizePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!tutorResizeRef.current) return;
      const next = window.innerWidth - e.clientX;
      const max = Math.min(COACH_WIDTH_MAX, window.innerWidth - 24);
      setTutorPanelWidthPx(Math.min(max, Math.max(COACH_WIDTH_MIN, next)));
    },
    [setTutorPanelWidthPx]
  );

  const onTutorResizePointerUp = useCallback((e: PointerEvent<HTMLDivElement>) => {
    tutorResizeRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }, []);

  return {
    coachPanelWidthPx,
    setCoachPanelWidthPx,
    tutorPanelWidthPx,
    onCoachResizePointerDown,
    onCoachResizePointerMove,
    onCoachResizePointerUp,
    onTutorResizePointerDown,
    onTutorResizePointerMove,
    onTutorResizePointerUp,
  };
}
