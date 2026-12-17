import { useEffect, useRef, useState, type RefObject } from 'react';
import { toast } from 'sonner';
import { sound, speechStudio } from '../../utils/audio.js';
import { readCssCustomProperty } from '../../lib/css-tokens.js';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';
import { useAudioInputStore } from '../../stores/useAudioInputStore.js';
import { estimatePitchContour, pitchEvidence, type PitchSegment } from '../../lib/pitch-analyze.js';
import { paintWaveFrame } from './PitchCanvasVisualizer.js';
import { recordMicrophone } from '../../lib/mic-recorder.js';

export interface PitchEvalResult { segments: PitchSegment[]; previous?: PitchSegment[] }
interface Options {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  pitchPattern: Array<'L' | 'H'>;
  pitchType: string;
  contextKey?: string;
  durationMs?: number;
}

/** The view owns the animation and discards late results when the word or device changes. */
export function usePitchRecorder({ canvasRef, pitchPattern, pitchType, contextKey = '', durationMs = 2800 }: Options) {
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'notice'; text: string } | null>(null);
  const [phase, setPhase] = useState<'idle' | 'requesting' | 'recording' | 'analyzing'>('idle');
  const [recordingProgress, setRecordingProgress] = useState(0);
  const [evalResult, setEvalResult] = useState<PitchEvalResult | null>(null);
  const active = useRef<{ cancel(): void } | null>(null);
  const mounted = useRef(false);
  const liveKey = useRef('');
  const deviceId = useAudioInputStore(state => state.preferredDeviceId);
  const [previous, setPrevious] = useState<PitchSegment[] | null>(null);
  const key = JSON.stringify([contextKey, pitchType, pitchPattern, deviceId]);
  liveKey.current = key;
  const theme = usePreferencesStore(state => state.theme);
  const colors = () => ({ trace: readCssCustomProperty('--visual-pitch-trace'), grid: readCssCustomProperty('--line-hairline-strong') });
  const clearEvalResult = () => {
    setFeedback(null);
    setPrevious(null);
    setEvalResult(null);
    if (canvasRef.current) paintWaveFrame(canvasRef.current, { analyser: null, elapsedSec: 0 }, colors());
  };
  const cancelRecording = () => {
    const capture = active.current;
    active.current = null;
    capture?.cancel();
    setPhase('idle');
    setRecordingProgress(0);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.cancel();
      active.current = null;
    };
  }, []);
  useEffect(() => {
    cancelRecording();
    clearEvalResult();
    const hide = () => { if (document.hidden) cancelRecording(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', cancelRecording);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', cancelRecording);
    };
  }, [key]);
  useEffect(() => {
    if (!active.current && canvasRef.current) paintWaveFrame(canvasRef.current, { analyser: null, elapsedSec: 0 }, colors());
  }, [theme, key, phase]);

  const startRecording = async () => {
    if (active.current) return;
    setFeedback(null);
    const requestKey = key;
    const pattern = [...pitchPattern];
    speechStudio.stop();
    sound.playClick();
    setEvalResult(null);
    setPhase('requesting');
    setRecordingProgress(0);
    let frame: number | undefined;
    const isCurrent = () => mounted.current && active.current === capture && liveKey.current === requestKey;
    const mic = recordMicrophone({
      deviceId,
      durationMs,
      onStart(analyser) {
        if (!isCurrent()) return;
        setPhase('recording');
        const started = performance.now();
        const tick = () => {
          if (!isCurrent()) return;
          const elapsed = performance.now() - started;
          if (canvasRef.current) paintWaveFrame(canvasRef.current, { analyser, elapsedSec: elapsed / 1000 }, colors());
          setRecordingProgress(Math.min(100, elapsed / durationMs * 100));
          if (elapsed < durationMs) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
      },
    });
    const capture = {
      cancel() {
        if (frame !== undefined) cancelAnimationFrame(frame);
        mic.cancel();
      },
    };
    active.current = capture;
    try {
      const samples = await mic.result;
      if (!samples || !isCurrent()) return;
      setPhase('analyzing');
      const segments = pitchEvidence(estimatePitchContour(samples.frames, samples.sampleRate), pattern);
      if (!segments) {
        setFeedback({ kind: 'notice', text: '有效发声太少、分段不清晰或音高超出 60–400 Hz，本次不显示对照。请在安静处重试。' });
        return;
      }
      setEvalResult({ segments, ...(previous ? { previous } : {}) });
      setPrevious(segments);
    } catch (cause) {
      if (isCurrent()) {
        const text = cause instanceof Error ? cause.message : '录音分析失败，请重新录音。';
        setFeedback({ kind: 'error', text });
        toast.error(text);
      }
    } finally {
      capture.cancel();
      if (active.current === capture) {
        active.current = null;
        if (mounted.current) setPhase('idle');
      }
    }
  };
  return {
    phase, isRecording: phase !== 'idle', recordingProgress, evalResult, startRecording, cancelRecording,
    clearEvalResult, hasMeasurement: previous !== null,
    error: feedback?.kind === 'error' ? feedback.text : null,
    notice: feedback?.kind === 'notice' ? feedback.text : null,
  };
}
