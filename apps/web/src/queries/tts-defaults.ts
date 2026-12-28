import { useQuery } from '@tanstack/react-query';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { detectTauri } from '../platform/capabilities.js';
import { localTtsDefaults } from '../platform/tts-defaults.js';

/** The desktop settings and provider picker share one immutable, offline query. */
export const desktopTtsQuery = {
  queryKey: ['tts-studio', 'defaults', 'desktop'],
  queryFn: localTtsDefaults,
  networkMode: 'always',
  staleTime: Infinity,
  retry: false,
} as const;

export interface TtsDefaults {
  defaultProvider: string;
  previewTexts: Record<string, string>;
}

function readDefaults(value: unknown): TtsDefaults {
  if (!value || typeof value !== 'object') throw new Error('网关 TTS 配置返回格式异常。');
  const record = value as Record<string, unknown>;
  const defaultProvider = record['defaultProvider'];
  const previewTexts = record['previewTexts'];
  if (typeof defaultProvider !== 'string' || !defaultProvider) {
    throw new Error('网关未返回默认 TTS 服务。');
  }
  if (!previewTexts || typeof previewTexts !== 'object' || Array.isArray(previewTexts)) {
    throw new Error('网关未返回试音文案配置。');
  }
  const texts: Record<string, string> = {};
  for (const [key, text] of Object.entries(previewTexts)) {
    if (typeof text === 'string' && text.trim()) texts[key] = text;
  }
  return { defaultProvider: defaultProvider.toLowerCase(), previewTexts: texts };
}

export function useTtsDefaultsQuery() {
  return useQuery<TtsDefaults>(detectTauri() ? desktopTtsQuery : {
    queryKey: ['tts-studio', 'defaults', GATEWAY_BASE_URL],
    queryFn: async () => {
      const res = await fetch(`${GATEWAY_BASE_URL}/api/tts-studio/defaults`);
      if (!res.ok) throw new Error(`TTS 配置同步失败 (${res.status})`);
      return readDefaults(await res.json());
    },
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}
