import { z } from 'zod';

const text = z.string().min(1);
const time = z.number().int().nonnegative().safe();
const unique = (rows: { id: string }[]) => new Set(rows.map((r) => r.id)).size === rows.length;
export const AgentQueueEntrySchema = z.object({ id: text, text, clientUserMessageId: z.string() });
export const AgentSessionListSchema = z.object({
  sessions: z
    .object({
      id: text,
      name: z.string().nullable(),
      preview: z.string(),
      createdAt: time,
      updatedAt: time,
      ephemeral: z.boolean(),
    })
    .array()
    .refine(unique),
  nextCursor: text.nullable(),
});
export const AgentProviderPublicSchema = z.object({
  configured: z.boolean(),
  hasApiKey: z.boolean(),
  name: z.string().optional(),
  model: text.optional(),
  baseUrl: text.optional(),
  wireApi: z.enum(['chat', 'responses']).optional(),
});
export const AgentRuntimePublicSchema = z.object({
  id: text,
  label: text,
  hint: z.string(),
  configured: z.boolean().nullable(),
  supportTier: z.enum(['tier1-verified', 'tier2-contract', 'experimental']).optional(),
  verifiedVersions: z.string().array().optional(),
  capabilities: z.object({ supportsHistory: z.boolean(), supportsSessionTools: z.boolean() }),
});
export const AgentRuntimeListSchema = z.object({ runtimes: AgentRuntimePublicSchema.array().refine(unique) });
export const AgentModelOptionsSchema = z.object({
  models: z.object({ value: text, label: text }).array(),
  efforts: text.array(),
  error: z.string().optional(),
  audioPromptSupport: z.enum(['supported', 'unsupported', 'transport-unavailable', 'unknown']).optional(),
});
const amount = z.union([z.string(), z.number().finite()]);
const quotaWindow = z.object({
  label: text,
  percentLeft: z.number().finite(),
  group: z.string().optional(),
  usedPercent: z.number().finite().optional(),
  windowDurationMins: z.number().finite().optional(),
  used: amount.optional(),
  total: amount.optional(),
  resetsAt: amount.optional(),
});
// No raw CLI output, account or free-form diagnostics in an Agent response.
export const AgentQuotaPublicSchema = z.object({
  runtimeId: text,
  updatedAt: time,
  status: z
    .enum(['ok', 'warning', 'exhausted', 'banned', 'unauthorized', 'unavailable', 'unknown'])
    .optional(),
  primaryWindow: quotaWindow.optional(),
  secondaryWindow: quotaWindow.optional(),
  credits: z
    .object({
      balance: amount.optional(),
      currency: z.string().optional(),
      unlimited: z.boolean().optional(),
    })
    .optional(),
});
