import { VOICE_SECONDS } from '@lexdistill/shared';
import { describeMicError } from './mic-error.js';

export interface MicSamples {
  frames: Float32Array;
  sampleRate: number;
}

interface MicRequest {
  deviceId: string;
  durationMs: number;
  onStart: (analyser: AnalyserNode) => void;
}

/** One capture, at the device rate. Never attach the mic directly to the speakers. */
export function recordMicrophone({ deviceId, durationMs, onStart }: MicRequest) {
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let started = false;
  let finishing = false;
  let closed = false;
  let resolve!: (samples: MicSamples | null) => void;
  let reject!: (error: Error) => void;
  const result = new Promise<MicSamples | null>((ok, fail) => { resolve = ok; reject = fail; });

  function releaseInput() {
    stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    stream = undefined;
  }

  function close(samples: MicSamples | null, error?: string) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    releaseInput();
    if (node) {
      node.port.onmessage = node.port.onmessageerror = node.onprocessorerror = null;
      node.port.close();
      node.disconnect();
    }
    source?.disconnect();
    void context?.close().catch(() => {});
    source = node = context = undefined;
    if (error) reject(new Error(error));
    else resolve(samples);
  }

  const fail = (message: string) => close(null, message);
  function limit(ms: number, message: string) {
    clearTimeout(timer);
    timer = setTimeout(() => fail(message), ms);
  }
  function finish() {
    if (!node || !started || closed || finishing) return;
    finishing = true;
    limit(1000, '未收到完整录音，请重新录音。');
    try {
      node.port.postMessage('finish');
      releaseInput();
    } catch { fail('无法结束录音，请重试。'); }
  }

  async function open() {
    if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > VOICE_SECONDS * 1000) {
      return fail('录音时长无效。');
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined' ||
        typeof AudioWorkletNode === 'undefined') return fail('当前环境不支持麦克风采样，请检查系统 WebView。');
    limit(20_000, '等待麦克风授权超时，请重试。');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
    });
    if (closed) return releaseInput();
    stream.getTracks().forEach(track => { track.onended = () => fail('麦克风连接已断开，请重新录音。'); });
    limit(5000, '麦克风未及时提供音频，请检查设备后重试。');
    const audio = new AudioContext();
    context = audio;
    if (!audio.audioWorklet) return fail('当前环境不支持本机音频处理，请检查系统 WebView。');
    const sampleRate = audio.sampleRate;
    const maxFrames = Math.round(sampleRate * durationMs / 1000);
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000 || !maxFrames) {
      return fail('无法使用当前音频采样率。');
    }
    await Promise.all([audio.resume(), audio.audioWorklet.addModule('/mic-pcm.worklet.js')]);
    if (closed) return;
    const analyser = audio.createAnalyser();
    analyser.fftSize = 256;
    source = audio.createMediaStreamSource(stream);
    node = new AudioWorkletNode(audio, 'lexdistill-mic', {
      channelCount: 1, channelCountMode: 'explicit', processorOptions: { maxFrames },
    });
    node.onprocessorerror = node.port.onmessageerror = () => fail('录音处理失败，请重新录音。');
    node.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (closed) return;
      if (!started && data === 'started') {
        started = true;
        limit(durationMs + 1000, '录音中断或超时，请重新录音。');
        onStart(analyser);
        return;
      }
      if (!started || !(data instanceof Float32Array) || !data.length || data.length > maxFrames ||
          (!finishing && data.length !== maxFrames) || !data.every(Number.isFinite)) {
        return fail('录音数据不完整，请重新录音。');
      }
      close({ frames: data, sampleRate });
    };
    source.connect(analyser);
    analyser.connect(node);
    node.connect(audio.destination);
  }
  void open().catch(cause => fail(describeMicError(cause)));
  return { result, finish, cancel: () => close(null) };
}
