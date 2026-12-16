import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { type VoiceClip, VOICE_SECONDS } from '@lexdistill/shared';
import { captureVoice, type CaptureState } from '../../lib/coach-recorder.js';
import { useAudioInputStore } from '../../stores/useAudioInputStore.js';
import { speechStudio } from '../../utils/audio.js';
import { Button } from '../ui/button.js';

interface Props {
  destination: string;
  onSend: (clip: VoiceClip) => void;
}

export function CoachVoiceInput(props: Props) {
  const deviceId = useAudioInputStore(s => s.preferredDeviceId);
  return <Recording key={deviceId} {...props} deviceId={deviceId} />;
}

function Recording({ destination, onSend, deviceId }: Props & { deviceId: string }) {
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
    if (capture.current) return;
    speechStudio.stop();
    capture.current = captureVoice(deviceId, setState);
  };
  const active = state.phase !== 'idle' && state.phase !== 'error';
  return <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
    {!active && <Button type="button" variant="outline" size="sm" onClick={() => { discard(); start(); }}>开始录音</Button>}
    {state.phase === 'recording' &&
      <Button type="button" size="sm" onClick={() => capture.current?.finish()}>结束录音</Button>}
    {state.phase === 'ready' &&
      <Button type="button" size="sm" onClick={() => {
        if (!capture.current) return;
        discard();
        onSend(state.clip);
      }}>发送原音</Button>}
    {active && <Button type="button" size="sm" variant="ghost" onClick={discard}>丢弃录音</Button>}
    {state.phase === 'error' ? <span role="alert">{state.message}</span> : <span role="status">
      {state.phase === 'requesting' ? '等待麦克风授权…' :
        state.phase === 'recording' ? '录音中，到时自动结束。' :
        state.phase === 'encoding' ? '正在处理录音…' :
        state.phase === 'ready' ? '将原音和输入框文字一起发给 ' + destination + '。LexDistill 对话记录不保存原音，运行时和服务商可能保留。' :
        '最长 ' + VOICE_SECONDS + ' 秒，确认后才发给 ' + destination + '。回复可用语音合成朗读。'}
    </span>}
  </div>;
}
