import { Hono } from 'hono';
import { z } from 'zod';
import { BusinessError } from '@lexdistill/shared';
import { AgentQuotaPublicSchema } from '@lexdistill/protocol';
import { clearAcpProvider, getAcpProviderStatus, saveAcpProvider } from '@yitom/acp-client/internal';
import { formatBusinessErrorResponse } from '../../errors/http-error-handler.js';
import type { GatewayDeps } from '../../composition/gateway-deps.js';
import {
  listAgentRuntimes,
  customRuntimeStatus,
  PROVIDER_PROTOCOL_ERROR,
  resolveAgentRuntimeId,
  normalizeAgentRuntimeId,
} from '../../runtime/router/runtime-catalog.js';

const invalid = (message: string) => new BusinessError('E_INVALID_INPUT', message, 'VALIDATION');
const settings = z.object({
  name: z.string().trim().optional(),
  baseUrl: z.string().trim().min(1),
  model: z.string().trim().min(1),
  apiKey: z.string().trim().min(1),
  wireApi: z.literal('responses'),
});
const endpointError = () =>
  new BusinessError('E_PROVIDER_WRITE', '无法确认本机供应商配置，请重新读取。', 'DATABASE', false);

export function createAgentRuntimeRoutes({ server }: GatewayDeps) {
  // The SDK owns a single provider slot. Do not overlap saves and clears.
  let pending = Promise.resolve();
  function change<T>(work: () => Promise<T>) {
    const result = pending.then(() => server.acpAdapterPool.changeProvider(work));
    pending = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
  function failure(cause: unknown) {
    return cause instanceof BusinessError && cause.code === 'E_PROVIDER_BUSY' ? cause : endpointError();
  }
  return new Hono()
    .get('/api/agent/runtimes', async (c) => {
      await pending;
      const rows = listAgentRuntimes();
      if (!server.nativeAgent) return c.json({ runtimes: [...rows, await customRuntimeStatus()] });
      const data = await server.nativeAgent.runtime.catalog(rows, await getAcpProviderStatus());
      return data.ok ? c.json(data.value) : formatBusinessErrorResponse(c, data.error);
    })
    .get('/api/agent/runtimes/:id/options', async (c) => {
      try {
        const runtimeId = resolveAgentRuntimeId(c.req.param('id'));
        const model = c.req.query('model')?.trim() || undefined;
        if (model && (model.length > 512 || /[\r\n\0]/.test(model)))
          return formatBusinessErrorResponse(c, invalid('模型名称无效。'));
        if (runtimeId === 'custom') await pending;
        const options = await server.acpAdapterPool.getRuntimeOptions(
          runtimeId,
          { ...(model ? {model} : {}), signal:c.req.raw.signal }
        );
        if (!server.nativeAgent) return c.json(options);
        const reply = await server.nativeAgent.runtime.options(runtimeId, model, options);
        return reply.ok ? c.json(reply.value) : formatBusinessErrorResponse(c, reply.error);
      } catch (cause) {
        return formatBusinessErrorResponse(
          c,
          cause instanceof BusinessError ? cause : invalid('无法读取模型和思考深度。')
        );
      }
    })
    .get('/api/agent/runtimes/:id/quota', async (c) => {
      try {
        const runtimeId = resolveAgentRuntimeId(c.req.param('id'));
        if (runtimeId === 'custom') await pending;
        const value = await server.acpAdapterPool.getRuntimeQuota(runtimeId,c.req.raw.signal);
        if (!server.nativeAgent) {
          const quota = AgentQuotaPublicSchema.nullable().parse(value);
          return c.json({
            runtimeId,
            quota: quota ? { ...quota, runtimeId: normalizeAgentRuntimeId(quota.runtimeId) } : null,
          });
        }
        const reply = await server.nativeAgent.runtime.quota(runtimeId, value);
        return reply.ok ? c.json(reply.value) : formatBusinessErrorResponse(c, reply.error);
      } catch (cause) {
        return formatBusinessErrorResponse(
          c,
          cause instanceof BusinessError ? cause : invalid('无法核对运行时额度。')
        );
      }
    })
    .get('/api/agent/provider', async (c) => {
      await pending;
      const stored = await getAcpProviderStatus();
      if (!server.nativeAgent) return c.json({ provider: stored });
      const reply = await server.nativeAgent.runtime.provider('read', stored);
      return reply.ok ? c.json({ provider: reply.value }) : formatBusinessErrorResponse(c, reply.error);
    })
    .post('/api/agent/provider', async (c) => {
      const body: unknown = await c.req.json().catch(() => null);
      if (!z.object({ wireApi: z.literal('responses') }).safeParse(body).success)
        return formatBusinessErrorResponse(
          c,
          new BusinessError('E_PROVIDER_PROTOCOL', PROVIDER_PROTOCOL_ERROR, 'VALIDATION')
        );
      const parsed = settings.safeParse(body);
      if (!parsed.success)
        return formatBusinessErrorResponse(c, invalid('请提供该端点的地址、模型和 API Key。'));
      const { apiKey, ...fields } = parsed.data;
      return change(async () => {
        if (server.nativeAgent) {
          const checked = await server.nativeAgent.runtime.provider('save', {
            ...fields,
            configured: true,
            hasApiKey: true,
          });
          if (!checked.ok) return formatBusinessErrorResponse(c, checked.error);
        }
        const saved = await saveAcpProvider({
          baseUrl: fields.baseUrl,
          model: fields.model,
          apiKey,
          wireApi: 'responses',
          ...(fields.name && { name: fields.name }),
        });
        if (!saved.ok) return formatBusinessErrorResponse(c, invalid(saved.error.message));
        return c.json({ provider: saved.value });
      }).catch(cause => formatBusinessErrorResponse(c, failure(cause)));
    })
    .delete('/api/agent/provider', (c) =>
      change(async () => {
        const cleared = await clearAcpProvider();
        if (!cleared.ok) return formatBusinessErrorResponse(c, endpointError());
        if (server.nativeAgent) {
          const reply = await server.nativeAgent.runtime.provider('clear', await getAcpProviderStatus());
          if (!reply.ok) return formatBusinessErrorResponse(c, endpointError());
        }
        return c.json({ ok: true });
      }).catch(cause => formatBusinessErrorResponse(c, failure(cause)))
    );
}
