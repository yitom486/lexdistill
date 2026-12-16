import type { AgentAudioAttachment } from '@lexdistill/agent-runtime';
import { BusinessError, VOICE_MAX_BYTES, VOICE_SAMPLE_RATE } from '@lexdistill/shared';
import { z } from 'zod';

const clip = z.object({
  mimeType: z.literal('audio/wav'),
  data: z.string().min(64).max(Math.ceil(VOICE_MAX_BYTES / 3) * 4),
}).strict();

const invalid = () => new BusinessError('E_AUDIO_INVALID', '录音无效或超过时限，请重新录音。', 'VALIDATION');

/** Reject noncanonical base64, truncated containers, metadata and mismatched sample formats. */
export function decodeCoachAudio(raw: unknown): AgentAudioAttachment {
  const result = clip.safeParse(raw);
  if (!result.success) throw invalid();
  const bytes = Buffer.from(result.data.data, 'base64');
  if (bytes.length <= 44 || bytes.length > VOICE_MAX_BYTES || bytes.length % 2 ||
      bytes.toString('base64') !== result.data.data ||
      bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.readUInt32LE(4) !== bytes.length - 8 ||
      bytes.toString('latin1', 8, 16) !== 'WAVEfmt ' || bytes.readUInt32LE(16) !== 16 ||
      bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 ||
      bytes.readUInt32LE(24) !== VOICE_SAMPLE_RATE || bytes.readUInt32LE(28) !== VOICE_SAMPLE_RATE * 2 ||
      bytes.readUInt16LE(32) !== 2 || bytes.readUInt16LE(34) !== 16 ||
      bytes.toString('latin1', 36, 40) !== 'data' || bytes.readUInt32LE(40) !== bytes.length - 44) {
    throw invalid();
  }
  return { bytes, mimeType: result.data.mimeType };
}
