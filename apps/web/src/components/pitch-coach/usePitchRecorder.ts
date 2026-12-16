import { useEffect, useRef, useState, type RefObject } from 'react';
import { toast } from 'sonner';
import { sound, speechStudio } from '../../utils/audio.js';
import { readCssCustomProperty } from '../../lib/css-tokens.js';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';
import { useAudioInputStore } from '../../stores/useAudioInputStore.js';
import { estimatePitchContour, pitchEvidence, type PitchSegment } from '../../lib/pitch-analyze.js';
import { paintWaveFrame } from './PitchCanvasVisualizer.js';
import { describeMicError } from '../../lib/mic-error.js';
import { releaseCapture, stopCapture, type PitchCapture } from './pitch-capture.js';

export interface PitchEvalResult { segments: PitchSegment[]; previous?: PitchSegment[] }
interface Options {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  pitchPattern: Array<'L' | 'H'>;
  pitchType: string;
  contextKey?: string;
  durationMs?: number;
}

/** A capture owns its microphone, final chunks and decoder until analysis or cancellation finishes. */
export function usePitchRecorder({ canvasRef, pitchPattern, pitchType, contextKey = '', durationMs = 2800 }: Options) {
  const [error, setError] = useState<string | null>(null);
  const reportError = (message: string) => { setError(message); toast.error(message); };
  const [phase, setPhase] = useState<'idle' | 'requesting' | 'recording' | 'analyzing'>('idle');
  const [recordingProgress, setRecordingProgress] = useState(0);
  const [evalResult, setEvalResult] = useState<PitchEvalResult | null>(null);
  const active = useRef<PitchCapture | null>(null);
  const mounted = useRef(false);
  const liveKey = useRef('');
  const deviceId = useAudioInputStore(state => state.preferredDeviceId);
  const [previous, setPrevious] = useState<PitchSegment[] | null>(null);
  const key = JSON.stringify([contextKey, pitchType, pitchPattern, deviceId]);
  liveKey.current = key;
  const theme = usePreferencesStore(state => state.theme);
  const colors = () => ({ trace: readCssCustomProperty('--visual-pitch-trace'), grid: readCssCustomProperty('--line-hairline-strong') });
  const clearEvalResult = () => {
    setPrevious(null);
    setEvalResult(null);
    if (canvasRef.current) paintWaveFrame(canvasRef.current, { analyser: null, elapsedSec: 0 }, colors());
  };
  const cancelRecording = () => {
    const capture = active.current;
    active.current = null;
    if (capture) releaseCapture(capture);
    setPhase('idle');
    setRecordingProgress(0);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (active.current) releaseCapture(active.current);
      active.current = null;
    };
  }, []);
  useEffect(() => {
    cancelRecording();
    clearEvalResult();
    setError(null);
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
    setError(null);
    const capture: PitchCapture = { stream: null, context: null, recorder: null, frame: null, finishStop: null, chunks: [] };
    active.current = capture;
    const requestKey = key;
    const pattern = [...pitchPattern];
    const isCurrent = () => mounted.current && active.current === capture && liveKey.current === requestKey;
    const abort = (message: string) => {
      if (!isCurrent()) return;
      cancelRecording();
      reportError(message);
    };
    speechStudio.stop();
    sound.playClick();
    setEvalResult(null);
    setPhase('requesting');
    setRecordingProgress(0);
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前环境不支持麦克风录音。');
      capture.deadline = setTimeout(() => abort('等待麦克风授权超时，请重试。'), 20_000);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      });
      clearTimeout(capture.deadline);
      if (!isCurrent()) { stream.getTracks().forEach(track => track.stop()); return; }
      capture.stream = stream;
      stream.getTracks().forEach(track => { track.onended = () => abort('麦克风连接已断开，请重新录音。'); });
      const context = new AudioContext();
      capture.context = context;
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(stream).connect(analyser);
      const recorder = new MediaRecorder(stream);
      capture.recorder = recorder;
      recorder.onerror = () => abort('录音失败，请检查麦克风。');
      recorder.ondataavailable = event => { if (event.data.size > 0) capture.chunks.push(event.data); };
      recorder.start();
      setPhase('recording');
      const started = Date.now();
      let finishing = false;
      const finish = async () => {
        if (!isCurrent() || finishing) return;
        finishing = true;
        clearTimeout(capture.deadline);
        capture.deadline = setTimeout(() => abort('录音分析超时，请重新录音。'), 5000);
        setPhase('analyzing');
        try {
          await stopCapture(capture);
          capture.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
          capture.stream = null;
          if (!isCurrent()) return;
          if (!capture.chunks.length) throw new Error('未检测到录音数据，请重新录音。');
          const raw = await new Blob(capture.chunks, { type: recorder.mimeType || 'audio/webm' }).arrayBuffer();
          const decoded = await context.decodeAudioData(raw);
          if (!isCurrent()) return;
          const segments = pitchEvidence(estimatePitchContour(decoded.getChannelData(0), decoded.sampleRate), pattern);
          if (!segments) {
            toast.info('有效发声太少或部分时段音高不清晰，请在安静处重新录音。');
            return;
          }
          setEvalResult({ segments, ...(previous ? { previous } : {}) });
          setPrevious(segments);
        } catch (cause) {
          if (isCurrent()) reportError(cause instanceof Error ? cause.message : '录音分析失败，请重新录音。');
        } finally {
          releaseCapture(capture);
          if (active.current === capture) { active.current = null; if (mounted.current) setPhase('idle'); }
        }
      };
      capture.deadline = setTimeout(() => void finish(), durationMs);
      const tick = () => {
        if (finishing) return;
        if (!isCurrent()) { releaseCapture(capture); return; }
        const elapsed = Date.now() - started;
        if (canvasRef.current) paintWaveFrame(canvasRef.current, { analyser, elapsedSec: elapsed / 1000 }, colors());
        setRecordingProgress(durationMs > 0 ? Math.min(100, elapsed / durationMs * 100) : 100);
        if (elapsed < durationMs) capture.frame = requestAnimationFrame(tick);
        else { capture.frame = null; void finish(); }
      };
      capture.frame = requestAnimationFrame(tick);
    } catch (cause) {
      if (isCurrent()) reportError(describeMicError(cause));
      releaseCapture(capture);
      if (active.current === capture) { active.current = null; if (mounted.current) setPhase('idle'); }
    }
  };
  return { phase, error, isRecording: phase !== 'idle', recordingProgress, evalResult, startRecording, cancelRecording, clearEvalResult, hasMeasurement: previous !== null };
}
