import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { captureVoice, type CaptureState } from '../lib/coach-recorder.js';
import { speechStudio } from '../utils/audio.js';

export function useVoiceCapture(deviceId: string) {
  const [state, setState] = useState<CaptureState>({ phase: 'idle' });
  const capture = useRef<ReturnType<typeof captureVoice> | null>(null);
  const discard = useCallback(() => {
    capture.current?.cancel();
    capture.current = null;
    setState({ phase: 'idle' });
  }, []);
  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) discard(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', discard);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', discard);
      capture.current?.cancel();
      capture.current = null;
    };
  }, [discard]);
  const start = () => {
    discard();
    speechStudio.stop();
    capture.current = captureVoice(deviceId, setState);
  };
  const take = () => {
    if (state.phase !== 'ready' || !capture.current) return;
    discard();
    return state.clip;
  };
  return { state, discard, take, start, finish: () => capture.current?.finish() };
}
