import { Hono } from 'hono';
import { z } from 'zod';
import { BusinessError } from '@lexdistill/shared';
import type { GatewayDeps } from '../../composition/gateway-deps.js';
import { formatBusinessErrorResponse } from '../../errors/http-error-handler.js';

const LimitSchema = z.coerce.number().int().min(1).max(200).default(50);

/**
 * 统一 OpenTelemetry Trace 查询路由（仅读取 `lexdistill-telemetry.db`；按 `:userId` 隔离）。
 */
export function createTelemetryRoutes(deps: GatewayDeps) {
  return new Hono()
    .get('/api/telemetry/:userId/traces', (c) => {
      const telemetry = deps.server?.telemetry;
      if (!telemetry) {
        return formatBusinessErrorResponse(
          c,
          new BusinessError('E_TELEMETRY_UNAVAILABLE', '遥测运行时未启用', 'DATABASE'),
        );
      }
      const userId = c.req.param('userId');
      const parsedLimit = LimitSchema.safeParse(c.req.query('limit') ?? 50);
      if (!parsedLimit.success) {
        return formatBusinessErrorResponse(
          c,
          new BusinessError('E_INVALID_INPUT', 'limit 参数需为 1..200 的整数', 'VALIDATION'),
        );
      }
      const namePrefix = c.req.query('namePrefix')?.trim() || undefined;
      const statusRaw = c.req.query('status');
      const status = statusRaw === 'ok' || statusRaw === 'error' ? statusRaw : undefined;
      const traces = telemetry.store.listTraces({
        userId,
        limit: parsedLimit.data,
        ...(namePrefix ? { namePrefix } : {}),
        ...(status ? { status } : {}),
      });
      return c.json({ traces });
    })
    .get('/api/telemetry/:userId/traces/:traceId', (c) => {
      const telemetry = deps.server?.telemetry;
      if (!telemetry) {
        return formatBusinessErrorResponse(
          c,
          new BusinessError('E_TELEMETRY_UNAVAILABLE', '遥测运行时未启用', 'DATABASE'),
        );
      }
      const detail = telemetry.store.getTraceWaterfall(
        c.req.param('traceId'),
        c.req.param('userId'),
      );
      if (!detail) {
        return formatBusinessErrorResponse(
          c,
          new BusinessError('E_TRACE_NOT_FOUND', '未找到对应的遥测链路', 'VALIDATION'),
        );
      }
      return c.json(detail);
    });
}
