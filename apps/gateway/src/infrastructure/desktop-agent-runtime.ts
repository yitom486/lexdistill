import { z } from 'zod';
import { audioSupport, BusinessError, err, type Result } from '@lexdistill/shared';
import {
  AgentRuntimePublicSchema,
  AgentRuntimeListSchema,
  AgentModelOptionsSchema,
  AgentProviderPublicSchema,
  AgentQuotaPublicSchema,
} from '@lexdistill/protocol';
import { normalizeAgentRuntimeId } from '../runtime/router/runtime-catalog.js';
import type { AgentRuntimeOptions } from '../runtime/router/runtime-options.js';

type Provider = z.infer<typeof AgentProviderPublicSchema>;
type Intent = 'read' | 'save' | 'clear';
type RuntimeCommand =
  | { kind: 'catalog'; entries: z.infer<typeof AgentRuntimePublicSchema>[]; provider: Provider }
  | { kind: 'provider'; intent: Intent; provider: Provider }
  | {
      kind: 'options';
      runtimeId: string;
      model?: string | undefined;
      models: AgentRuntimeOptions['models'];
      efforts: string[];
      audioPromptSupport: string;
      failed: boolean;
    }
  | { kind: 'quota'; runtimeId: string; quota: z.infer<typeof AgentQuotaPublicSchema> | null };
export type RuntimeQuery = { action: 'runtime'; command: RuntimeCommand };

const invalid = () =>
  err(new BusinessError('E_INVALID_INPUT', '模型或服务地址无效，请检查配置。', 'VALIDATION'));
const publicProvider = (value: unknown) => {
  const provider = AgentProviderPublicSchema.safeParse(value);
  if (!provider.success) return;
  const { baseUrl } = provider.data;
  if (baseUrl) {
    try {
      const url = new URL(baseUrl);
      if (url.username || url.password || url.search || url.hash) return;
    } catch {
      return;
    }
  }
  return provider.data;
};

export function createDesktopRuntime(
  request: <T>(query: RuntimeQuery, parse: (raw: unknown) => T) => Promise<Result<T, BusinessError>>
) {
  return {
    async catalog(entries: unknown, stored: unknown) {
      const rows = AgentRuntimePublicSchema.array().safeParse(entries);
      const provider = publicProvider(stored);
      if (!rows.success || !provider) return invalid();
      return request(
        { action: 'runtime', command: { kind: 'catalog', entries: rows.data, provider } },
        (raw) => {
          const data = AgentRuntimeListSchema.extend({ kind: z.literal('catalog') })
            .strict()
            .parse(raw);
          if (
            data.runtimes.length !== rows.data.length + 1 ||
            data.runtimes.at(-1)?.id !== 'custom' ||
            rows.data.some((v, i) => data.runtimes[i]?.id !== v.id)
          )
            throw new Error();
          return { runtimes: data.runtimes };
        }
      );
    },
    async provider(intent: Intent, input: unknown) {
      const provider = publicProvider(input);
      if (!provider) return invalid();
      return request({ action: 'runtime', command: { kind: 'provider', intent, provider } }, (raw) => {
        const parsed = z
          .object({
            kind: z.literal('provider'),
            intent: z.literal(intent),
            provider: AgentProviderPublicSchema.strict(),
          })
          .strict()
          .parse(raw).provider;
        if (
          parsed.configured !== provider.configured ||
          parsed.hasApiKey !== provider.hasApiKey ||
          parsed.baseUrl !== provider.baseUrl?.trim() ||
          parsed.model !== provider.model?.trim() ||
          parsed.name !== (provider.name?.trim() || undefined) ||
          parsed.wireApi !== provider.wireApi
        )
          throw new Error();
        return parsed;
      });
    },
    async options(runtimeId: string, model: string | undefined, value: AgentRuntimeOptions) {
      const options = AgentModelOptionsSchema.safeParse(value);
      if (!options.success) return invalid();
      const { models, efforts, audioPromptSupport, error } = options.data;
      return request(
        {
          action: 'runtime',
          command: {
            kind: 'options',
            runtimeId,
            model,
            models,
            efforts,
            audioPromptSupport: audioSupport(audioPromptSupport),
            failed: !!error,
          },
        },
        (raw) =>
          z
            .object({
              kind: z.literal('options'),
              runtimeId: z.literal(runtimeId),
              model: z.literal(model ?? null),
              options: AgentModelOptionsSchema.strict(),
            })
            .strict()
            .parse(raw).options
      );
    },
    async quota(runtimeId: string, value: unknown) {
      const result = AgentQuotaPublicSchema.nullable().safeParse(value);
      if (!result.success) return invalid();
      const quota = result.data
        ? { ...result.data, runtimeId: normalizeAgentRuntimeId(result.data.runtimeId) }
        : null;
      return request({ action: 'runtime', command: { kind: 'quota', runtimeId, quota } }, (raw) => {
        const parsed = z
          .object({
            kind: z.literal('quota'),
            runtimeId: z.literal(runtimeId),
            quota: AgentQuotaPublicSchema.strict()
              .extend({ runtimeId: z.literal(runtimeId) })
              .nullable(),
          })
          .strict()
          .parse(raw);
        if (!!parsed.quota !== !!quota) throw new Error();
        return { runtimeId, quota: parsed.quota };
      });
    },
  };
}
