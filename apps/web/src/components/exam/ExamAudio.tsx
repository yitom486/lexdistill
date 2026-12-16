import { InputDeviceLabel } from '../audio/InputDeviceLabel.js';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useVoiceCapture } from '../../hooks/useVoiceCapture.js';
import { useAudioInputStore } from '../../stores/useAudioInputStore.js';
import { speechStudio } from '../../utils/audio.js';
import { Button } from '../ui/button.js';

/** Only an uninterrupted end event unlocks the exercise. */
function usePlayback() {
  const [status, setStatus] = useState<'idle' | 'playing' | 'heard' | 'error'>('idle');
  const owner = useRef<{ epoch?: number } | null>(null);
  const stop = useCallback(() => {
    const epoch = owner.current?.epoch;
    owner.current = null;
    if (epoch !== undefined && epoch === speechStudio.getStopEpoch()) speechStudio.stop();
    setStatus('idle');
  }, []);
  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    const unsubscribe = speechStudio.subscribe(() => {
      if (owner.current?.epoch !== undefined && speechStudio.getStopEpoch() !== owner.current.epoch) {
        owner.current = null;
        setStatus('idle');
      }
    });
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
      unsubscribe();
      stop();
    };
  }, [stop]);
  const play = (start: (callbacks: { onEnd: () => void; onError: () => void }) => Promise<void>) => {
    stop();
    setStatus('playing');
    // Read the engine generation after starting playback. Starting also stops prior audio.
    const attempt: { epoch?: number } = {};
    owner.current = attempt;
    const done = (result: 'heard' | 'error') => {
      if (owner.current !== attempt) return;
      owner.current = null;
      setStatus(result);
    };
    const callbacks = { onEnd: () => done('heard'), onError: () => done('error') };
    try {
      const playing = start(callbacks);
      attempt.epoch = speechStudio.getStopEpoch();
      void playing.catch(callbacks.onError);
    } catch { callbacks.onError(); }
  };
  return { status, play, stop };
}

export function ExamListening({ script, english, children }: {
  script: string; english: boolean; children: React.ReactNode;
}) {
  const { status, play, stop } = usePlayback();
  return <>
    <p className="text-xs text-ink-muted">使用当前语音合成设置朗读原创材料，播放结束后可作答。</p>
    {status === 'playing' ? <Button variant="outline" onClick={stop}>停止播放</Button> :
      <Button variant="outline" onClick={() => play(cb => speechStudio.speak(script,
        { lang: english ? 'EN' : 'JA', purpose: 'preview', ...cb }))}>播放听力</Button>}
    {status === 'error' && <p role="alert">播放失败，请检查语音设置后重试。</p>}
    {status === 'heard' && children}
  </>;
}

export function ExamSpeaking({ children }: { children: React.ReactNode }) {
  const deviceId = useAudioInputStore(s => s.preferredDeviceId);
  return <LocalReplay key={deviceId} deviceId={deviceId}>{children}</LocalReplay>;
}

function LocalReplay({ deviceId, children }: { deviceId: string; children: React.ReactNode }) {
  const { state, discard, start, finish } = useVoiceCapture(deviceId);
  const { status, play, stop } = usePlayback();
  return <>
    <InputDeviceLabel />
    <p className="text-xs text-ink-muted">录音仅在本机回听，最长 30 秒。回听后填写自评，只保存文字。离开本题会丢弃录音。</p>
    <div className="flex flex-wrap gap-2">
      {(state.phase === 'idle' || state.phase === 'error') && <Button onClick={start}>开始录音</Button>}
      {state.phase === 'requesting' && <span role="status">等待麦克风授权…</span>}
      {state.phase === 'encoding' && <span role="status">正在处理录音…</span>}
      {state.phase === 'recording' && <Button onClick={finish}>结束录音</Button>}
      {state.phase === 'ready' && (status === 'playing' ? <Button onClick={stop}>停止回听</Button> :
        <Button onClick={() => play(cb => speechStudio.playLocalFile(
          'data:audio/wav;base64,' + state.clip.data, '本次口语练习', cb))}>回听录音</Button>)}
      {state.phase !== 'idle' && state.phase !== 'error' &&
        <Button variant="outline" onClick={() => { stop(); discard(); }}>丢弃录音</Button>}
    </div>
    {state.phase === 'error' && <p role="alert">{state.message}</p>}
    {status === 'error' && <p role="alert">回听失败，请重试。</p>}
    {status === 'heard' && state.phase === 'ready' && children}
  </>;
}
