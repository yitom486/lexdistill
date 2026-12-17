import { useLayoutEffect, useRef, type RefObject } from 'react';

/** The workbench scrolls one document. WebKit clamps its offset when the two panels line up. */
export function useReadingLayout(passageRef: RefObject<HTMLDivElement | null>, scope: string) {
  const questionRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const passage = passageRef.current;
    const question = questionRef.current;
    const viewport = passage?.closest('main');
    if (!viewport || !passage || !question || typeof ResizeObserver === 'undefined') return;

    // Read the actual layout, so CSS container queries remain the only breakpoint owner.
    const layout = () => question.getBoundingClientRect().top > passage.getBoundingClientRect().top + 1
      ? 'stacked' : 'split';
    let current = layout();
    const offsets = new Map([[current, viewport.scrollTop]]);
    let answering = false;
    const rememberFocus = (event: Event) => {
      if (event.target instanceof Node) answering = question.contains(event.target);
    };
    const rememberOffset = () => {
      // Ignore a clamp event that arrives ahead of the ResizeObserver notification.
      if (current === layout()) offsets.set(current, viewport.scrollTop);
    };
    const resize = new ResizeObserver(() => {
      const next = layout();
      if (current === next) return;
      current = next;
      const saved = offsets.get(next);
      if (saved !== undefined) viewport.scrollTop = saved;
      else if (next === 'stacked' && answering) {
        viewport.scrollTop += question.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      }
      offsets.set(next, viewport.scrollTop);
    });
    resize.observe(passage);
    resize.observe(question);
    viewport.addEventListener('scroll', rememberOffset, { passive: true });
    viewport.addEventListener('focusin', rememberFocus);
    viewport.addEventListener('pointerdown', rememberFocus);
    return () => {
      resize.disconnect();
      viewport.removeEventListener('scroll', rememberOffset);
      viewport.removeEventListener('focusin', rememberFocus);
      viewport.removeEventListener('pointerdown', rememberFocus);
    };
  }, [passageRef, scope]);
  return questionRef;
}
