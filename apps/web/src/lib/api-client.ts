import { hc } from 'hono/client';
import type { Hono } from 'hono';

// Browser client contract only. The desktop entry uses local Rust commands.
type ReadPath = '/api/annotations/:userId/:documentId' | '/api/reading/sets/:userId'
  | '/api/curriculum/kana' | '/api/curriculum/kana/queue/:userId'
  | '/api/curriculum/hangul' | '/api/documents/:userId';
type WritePath = '/api/annotations/:userId' | '/api/reading/generate/:userId'
  | '/api/reading/practice/:userId' | '/api/reading/review/:userId'
  | '/api/learning/content/:userId' | '/api/curriculum/kana/practice/:userId'
  | '/api/curriculum/hangul/practice/:userId' | '/api/cards/:userId' | '/api/questions/:userId';
type Endpoint = {
  input: { param?: Record<string, string>; query?: Record<string, string>; json?: unknown };
  output: unknown; outputFormat: 'json'; status: 200;
};
type GatewayAppType = Hono<{}, { [K in ReadPath]: { $get: Endpoint } } & { [K in WritePath]: { $post: Endpoint } }>;

const DEFAULT_GATEWAY_BASE_URL = 'lexdistill-unavailable://gateway';

export let GATEWAY_BASE_URL = DEFAULT_GATEWAY_BASE_URL;

export let apiClient = hc<GatewayAppType>(GATEWAY_BASE_URL);

export function configureGatewayBaseUrl(baseUrl: string): void {
  const normalized = baseUrl.replace(/\/$/, '');
  if (!/^https?:\/\/localhost:\d+$/.test(normalized)) return;
  GATEWAY_BASE_URL = normalized;
  apiClient = hc<GatewayAppType>(normalized);
}
