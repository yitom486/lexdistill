import type { AcpAgentQuota } from '@yitom/acp-client';
import { z } from 'zod';
import { BusinessError } from '@lexdistill/shared';
import type { AgentRuntimeOptions } from '../../runtime/router/runtime-options.js';
import { failure, NativeProcess, type HostOptions } from './process.js';

const catalog = z
  .object({
    models: z.array(z.object({ value: z.string().min(1), label: z.string().min(1) }).strict()).min(1),
    efforts: z.array(z.string().min(1)),
    audioPromptSupport: z.enum(['supported', 'unsupported', 'unknown']),
    error: z.string().optional(),
  })
  .strict();
const window = z
  .object({
    label: z.string(),
    usedPercent: z.number().int(),
    percentLeft: z.number().int().min(0).max(100),
    windowDurationMins: z.number().int().optional(),
    resetsAt: z.number().int().optional(),
  })
  .strict();
const limits = z
  .object({
    runtimeId: z.literal('codex-native'),
    primaryWindow: window.optional(),
    secondaryWindow: window.optional(),
    extraWindows: z.array(window).optional(),
    status: z.literal('exhausted').optional(),
  })
  .strict();

export async function readQuota(worker: NativeProcess): Promise<AcpAgentQuota | null> {
  const reply = await worker.request({ op: 'quota' }).result;
  if (!reply.ok) throw new Error(reply.error.message);
  if (reply.value === null) return null;
  const data = limits.parse(reply.value);
  return { ...data, updatedAt: Date.now() } as AcpAgentQuota;
}

async function inspect<T>(
  host: HostOptions,
  read: (worker: NativeProcess) => Promise<T>,
  signal?: AbortSignal,
) {
  if (signal?.aborted) return null;
  const worker = new NativeProcess(host);
  const stop = () => {
    void worker.finish();
  };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const reply = await read(worker);
    return signal?.aborted ? null : reply;
  } catch (error) {
    if (signal?.aborted) return null;
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
    if (!(await worker.finish()))
      throw new BusinessError('E_ACP_CLOSE', '原生探针退出异常。', 'AGENT_RUNTIME');
  }
}

export function probeQuota(host: HostOptions, signal?: AbortSignal) {
  return inspect(host, readQuota, signal);
}

export async function probeCatalog(
  host: HostOptions,
  model?: string,
  signal?: AbortSignal,
): Promise<AgentRuntimeOptions> {
  const unavailable = (error: string) => ({ models: [], efforts: [], error });
  try {
    return (
      (await inspect(
        host,
        async (worker) => {
          const reply = await worker.request({ op: 'catalog', model: model?.trim() || undefined }).result;
          if (!reply.ok) return unavailable(reply.error.message);
          const { error, ...options } = catalog.parse(reply.value);
          return error ? { ...options, error } : options;
        },
        signal,
      )) ?? unavailable('运行时探测已取消。')
    );
  } catch (error) {
    if (signal?.aborted || error instanceof BusinessError) throw error;
    return unavailable(failure().error.message);
  }
}
