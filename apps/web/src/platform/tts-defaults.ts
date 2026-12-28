import { z } from 'zod';
import { tauriInvoke } from './tauri-capabilities.js';

const text = z.string().trim().min(1);
const id = z.string().regex(/^[a-z0-9-]+$/);
const catalog = z.object({
  defaultProvider: id,
  providers: z.array(z.object({ id, displayName: text }).strict()).min(1),
  previewTexts: z.object({ en: text, ja: text, ko: text }).strict(),
}).strict();

export async function localTtsDefaults() {
  const result = catalog.safeParse(await tauriInvoke('local_tts_defaults'));
  if (result.success) {
    const { providers, defaultProvider } = result.data;
    if (providers[0]?.id === defaultProvider && new Set(providers.map(p => p.id)).size === providers.length) {
      return result.data;
    }
  }
  throw new Error('内置语音服务与试音文案不完整，请检查应用版本。');
}
