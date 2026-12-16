import { VOICE_SAMPLE_RATE, VOICE_SECONDS, type VoiceClip } from '@lexdistill/shared';
import { pcmChunksToWavBlob } from './pcm-audio.js';
import { describeMicError } from './mic-error.js';

export type CaptureState =
  | { phase: 'idle' | 'requesting' | 'recording' | 'encoding' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; clip: VoiceClip };

async function encode(chunks: Blob[]): Promise<VoiceClip> {
  const raw = await new Blob(chunks).arrayBuffer();
  const context = new OfflineAudioContext(1, 1, VOICE_SAMPLE_RATE);
  const decoded = await context.decodeAudioData(raw);
  if (!decoded.length || decoded.sampleRate !== VOICE_SAMPLE_RATE || decoded.length > VOICE_SAMPLE_RATE * VOICE_SECONDS) {
    throw new Error('录音时长或采样率无效，请重新录音。');
  }
  const pcm = new Uint8Array(decoded.length * 2);
  const view = new DataView(pcm.buffer);
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
  for (let i = 0; i < decoded.length; i++) {
    let sample = 0;
    for (const channel of channels) sample += channel[i]!;
    view.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, sample / channels.length)) * 32767), true);
  }
  const bytes = new Uint8Array(await pcmChunksToWavBlob([pcm], VOICE_SAMPLE_RATE).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { mimeType: 'audio/wav', data: btoa(binary) };
}

/** One acquisition attempt owns its permission callback, recording and encoder. No network access. */
export function captureVoice(deviceId: string, update: (state: CaptureState) => void) {
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let closed = false;
  let finishing = false;
  let timer: ReturnType<typeof setTimeout>;
  const chunks: Blob[] = [];
  let size = 0;

  function releaseMic() {
    stream?.getTracks().forEach(track => {
      track.onended = null;
      track.stop();
    });
    stream = undefined;
  }
  function close() {
    closed = true;
    clearTimeout(timer);
    if (recorder) {
      recorder.onstop = recorder.ondataavailable = recorder.onerror = null;
      try { if (recorder.state !== 'inactive') recorder.stop(); } catch { /* The track still needs releasing. */ }
      recorder = undefined;
    }
    releaseMic();
    chunks.length = 0;
  }
  function fail(message: string) {
    if (closed) return;
    close();
    update({ phase: 'error', message });
  }
  function finish() {
    if (closed || finishing || !recorder) return;
    finishing = true;
    clearTimeout(timer);
    timer = setTimeout(() => fail('录音处理超时，请重新录音。'), 5000);
    update({ phase: 'encoding' });
    try {
      recorder.stop();
      releaseMic();
    } catch {
      fail('无法结束录音，请重试。');
    }
  }
  async function start() {
    update({ phase: 'requesting' });
    timer = setTimeout(() => fail('等待麦克风授权超时，请重试。'), 20_000);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof OfflineAudioContext === 'undefined') {
        return fail('此环境不支持录音，可继续文字对话。');
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
      });
      if (closed) return releaseMic();
      stream.getTracks().forEach(track => { track.onended = () => fail('麦克风连接已断开，请重新录音。'); });
      recorder = new MediaRecorder(stream);
      recorder.onerror = () => fail('录音失败，请检查麦克风。');
      recorder.ondataavailable = event => {
        if (closed || !event.data.size) return;
        size += event.data.size;
        if (size > 4 * 1024 * 1024) return fail('录音过大，请缩短后重试。');
        chunks.push(event.data);
      };
      recorder.onstop = async () => {
        if (closed) return;
        if (!finishing || !chunks.length) return fail('未收到完整录音，请重新录音。');
        try {
          const clip = await encode(chunks);
          if (closed) return;
          close();
          update({ phase: 'ready', clip });
        } catch {
          fail('无法读取录音或录音过长，请重新录音。');
        }
      };
      recorder.start(1000);
      clearTimeout(timer);
      // Leave room for the recorder's trailing codec frame.
      timer = setTimeout(finish, (VOICE_SECONDS - 1) * 1000);
      update({ phase: 'recording' });
    } catch (cause) { fail(describeMicError(cause)); }
  }
  void start();
  return { finish, cancel: close };
}
