import { z } from 'zod';
import type { AnkiPushResult, AnkiPushTts } from '../queries/anki-queries.js';
import { invokeLocal } from './local-review.js';

const settings = z.object({
  enabled: z.boolean(),
  endpoint: z.string().url().refine(value => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
        !url.username && !url.password && !url.search && !url.hash && url.port !== '0';
    } catch {
      return false;
    }
  }),
});
const status = settings.extend({
  connected: z.boolean(),
  ankiVersion: z.number().int().safe().min(6).nullable(),
}).refine(s => s.connected === (s.ankiVersion !== null) && (!s.connected || s.enabled));

export async function localAnkiStatus() {
  const result = status.safeParse(await invokeLocal('local_anki_status', {}));
  if (!result.success) throw new Error('Anki 状态回执不完整，请重新检测。');
  return result.data;
}

export async function localSaveAnkiSettings(patch: Partial<z.infer<typeof settings>>) {
  const result = settings.safeParse(await invokeLocal('local_save_anki_settings', { patch }));
  if (!result.success || (patch.enabled !== undefined && result.data.enabled !== patch.enabled) ||
      (patch.endpoint !== undefined && new URL(patch.endpoint.trim() || 'http://127.0.0.1:8765').href.replace(/\/$/, '') !== result.data.endpoint)) {
    throw new Error('Anki 设置回执与提交内容不符，请重新读取。');
  }
  return result.data;
}

const receipt = z.object({
  cardId: z.string().min(1), noteId: z.number().int().positive().safe(),
  deckName: z.string().trim().min(1), modelName: z.string().trim().min(1), formatId: z.string().min(1),
  audioStored: z.boolean(), audioSkippedReason: z.string().trim().min(1).optional(), ttsWarning: z.string().trim().min(1).optional(),
});

export async function localPushAnki(request: {
  cardId: string; formatId?: string; deckName?: string; tts?: AnkiPushTts;
}): Promise<AnkiPushResult> {
  const result = receipt.safeParse(await invokeLocal('local_push_anki', { request }));
  if (!result.success) throw new Error('Anki 推送回执不完整，请在 Anki 中确认是否已写入。');
  const { cardId, audioSkippedReason, ttsWarning, ...note } = result.data;
  if (cardId !== request.cardId || note.formatId !== (request.formatId ?? 'study-basic') ||
      (request.deckName !== undefined && request.deckName !== note.deckName) ||
      note.audioStored === Boolean(audioSkippedReason) || (!request.tts && (note.audioStored || ttsWarning))) {
    throw new Error('Anki 推送回执与当前卡片不符，请在 Anki 中确认是否已写入。');
  }
  return { ...note, ...(audioSkippedReason && { audioSkippedReason }), ...(ttsWarning && { ttsWarning }) };
}
