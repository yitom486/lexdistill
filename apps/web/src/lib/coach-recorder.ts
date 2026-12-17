import { VOICE_SAMPLE_RATE, VOICE_SECONDS, type VoiceClip } from '@lexdistill/shared';
import { pcmChunksToWavBlob } from './pcm-audio.js';
import { recordMicrophone, type MicSamples } from './mic-recorder.js';

export type CaptureState =
  | { phase: 'idle' | 'requesting' | 'recording' | 'encoding' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; clip: VoiceClip };

async function resample({ frames, sampleRate }: MicSamples) {
  if (sampleRate === VOICE_SAMPLE_RATE) return frames;
  const length = Math.round(frames.length * VOICE_SAMPLE_RATE / sampleRate);
  if (!length || length > VOICE_SAMPLE_RATE * VOICE_SECONDS) throw new Error('录音时长无效，请重新录音。');
  const context = new OfflineAudioContext(1, length, VOICE_SAMPLE_RATE);
  const buffer = context.createBuffer(1, frames.length, sampleRate);
  buffer.getChannelData(0).set(frames);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start();
  const rendered = await context.startRendering();
  if (rendered.length !== length || rendered.sampleRate !== VOICE_SAMPLE_RATE) {
    throw new Error('录音采样率无效，请重新录音。');
  }
  return rendered.getChannelData(0);
}

async function encode(samples: MicSamples): Promise<VoiceClip> {
  const frames = await resample(samples);
  const pcm = new Uint8Array(frames.length * 2);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < frames.length; i++) {
    const sample = frames[i]!;
    if (!Number.isFinite(sample)) throw new Error('录音数据无效，请重新录音。');
    view.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
  }
  const bytes = new Uint8Array(await pcmChunksToWavBlob([pcm], VOICE_SAMPLE_RATE).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { mimeType: 'audio/wav', data: btoa(binary) };
}

/** Acquire once and offer a WAV for explicit confirmation. No network or storage access. */
export function captureVoice(deviceId: string, update: (state: CaptureState) => void) {
  let closed = false;
  let recording = false;
  let timer: ReturnType<typeof setTimeout>;
  update({ phase: 'requesting' });
  const capture = recordMicrophone({
    deviceId, durationMs: (VOICE_SECONDS - 1) * 1000,
    onStart() { recording = true; update({ phase: 'recording' }); },
  });
  function cancel() {
    closed = true;
    clearTimeout(timer);
    capture.cancel();
  }
  function fail(message: string) {
    if (closed) return;
    cancel();
    update({ phase: 'error', message });
  }
  function finish() {
    if (closed || !recording) return;
    recording = false;
    capture.finish();
    update({ phase: 'encoding' });
  }
  void capture.result.then(async samples => {
    if (closed || !samples) return;
    if (recording) update({ phase: 'encoding' });
    recording = false;
    timer = setTimeout(() => fail('录音处理超时，请重新录音。'), 5000);
    try {
      const clip = await encode(samples);
      if (closed) return;
      cancel();
      update({ phase: 'ready', clip });
    } catch { fail('无法处理录音，请重新录音。'); }
  }, (cause: unknown) => fail(cause instanceof Error ? cause.message : '录音失败，请重试。'));
  return { finish, cancel };
}
