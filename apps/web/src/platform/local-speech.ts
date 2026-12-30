import { invokeLocal } from './local-review.js';
import type { TtsStreamBody, TtsStreamResult } from '../lib/tts-stream.js';

export async function localSpeech(body: TtsStreamBody, key: string, signal: AbortSignal): Promise<TtsStreamResult> {
  signal.throwIfAborted();
  const requestId = crypto.randomUUID();
  const stop = () => { void invokeLocal('local_stop_speech', { requestId }).catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const wav = await invokeLocal('local_synthesize_speech', {
      requestId, request: {
        text: body.text, endpoint: body.endpoint, model: body.model, voice: body.voiceName,
        speed: body.speed ?? 1, key: key || null,
      },
    });
    signal.throwIfAborted();
    if (!(wav instanceof ArrayBuffer) || wav.byteLength < 44 || wav.byteLength > 12 * 1024 * 1024) {
      throw new Error('本机语音回执无效。');
    }
    // A complete WAV carries its own rate. Only raw PCM needs a separate rate.
    return { chunks: [new Uint8Array(wav)], mimeType: 'audio/wav', sampleRate: 0 };
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
