export type AudioPromptSupport = 'supported' | 'unsupported' | 'transport-unavailable' | 'unknown';

export function audioSupport(value: unknown): AudioPromptSupport {
  return value === 'supported' || value === 'unsupported' || value === 'transport-unavailable' ? value : 'unknown';
}

export function audioBlockReason(value: unknown): string | undefined {
  switch (audioSupport(value)) {
    case 'supported': return undefined;
    case 'unsupported': return '当前模型不支持原音输入，可继续文字对话。';
    case 'transport-unavailable': return '当前运行时无法转发录音，可继续文字对话。';
    case 'unknown': return '尚未确认当前模型能接收原音，可继续文字对话。';
  }
}

/** One mono PCM16 WAV, with a canonical 44-byte header. */
export const VOICE_SAMPLE_RATE = 16_000;
export const VOICE_SECONDS = 30;
export const VOICE_MAX_BYTES = 44 + VOICE_SAMPLE_RATE * 2 * VOICE_SECONDS;
export interface VoiceClip { mimeType: 'audio/wav'; data: string }
