import { Hono } from 'hono';
import { validator } from 'hono/validator';
import { isOk, BusinessError } from '@lexdistill/shared';
import { createAgentRuntimeRoutes } from './agent-runtime-routes.js';
import { formatBusinessErrorResponse } from '../../errors/http-error-handler.js';
import type { GatewayDeps } from '../../composition/gateway-deps.js';

/** Provider-neutral Agent management routes. */
export function createAgentRoutes(deps: GatewayDeps) {
  return new Hono()
    .get('/api/agent/status', async (c) => {
      const res = await deps.server.getAgentStatus();
      return c.json(res.value);
    })
    .get('/api/agent/sessions', async (c) => {
      const limit = Number(c.req.query('limit') || 40);
      const cursor = c.req.query('cursor') || undefined;
      const searchTerm = c.req.query('q') || undefined;
      const res = await deps.server.listAgentSessions({
        limit: Number.isFinite(limit) ? limit : 40,
        ...(cursor ? { cursor } : {}),
        ...(searchTerm ? { searchTerm } : {}),
      });
      if (!isOk(res)) {
        return formatBusinessErrorResponse(c, res.error, 'AGENT_SESSIONS');
      }
      return c.json(res.value);
    })
    .get('/api/agent/sessions/:sessionId/items', async (c) => {
      const sessionId = c.req.param('sessionId');
      const limit = Number(c.req.query('limit') || 80);
      const res = await deps.server.listAgentSessionItems({
        sessionId,
        limit: Number.isFinite(limit) ? limit : 80,
      });
      if (!isOk(res)) {
        return formatBusinessErrorResponse(c, res.error, 'AGENT_SESSION_ITEMS');
      }
      return c.json(res.value);
    })
    .post('/api/agent/sessions/:sessionId/name', async (c) => {
      const sessionId = c.req.param('sessionId');
      const body = (await c.req.json().catch(() => ({}))) as { name?: string };
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!name) {
        return formatBusinessErrorResponse(
          c,
          new BusinessError('E_INVALID_INPUT', '缺少会话名称', 'VALIDATION'),
          'AGENT_SESSION_NAME'
        );
      }
      const res = await deps.server.setAgentSessionName(sessionId, name);
      if (!isOk(res)) {
        return formatBusinessErrorResponse(c, res.error, 'AGENT_SESSION_NAME');
      }
      return c.json({ ok: true, sessionId, name: typeof res.value === 'string' ? res.value : name });
    })
    .post('/api/agent/sessions/:sessionId/archive', async (c) => {
      const sessionId = c.req.param('sessionId');
      const res = await deps.server.archiveAgentSession(sessionId);
      if (!isOk(res)) {
        return formatBusinessErrorResponse(c, res.error, 'AGENT_SESSION_ARCHIVE');
      }
      return c.json({ ok: true, sessionId });
    })
    .get('/api/agent/sessions/:sessionId/queue', async (c) => {
      const sessionId = c.req.param('sessionId');
      const limit = Number(c.req.query('limit') || 20);
      const res = await deps.server.listAgentQueue({
        sessionId,
        limit: Number.isFinite(limit) ? limit : 20,
      });
      if (!isOk(res)) {
        return formatBusinessErrorResponse(c, res.error, 'AGENT_QUEUE_LIST');
      }
      return c.json(res.value);
    })
    .post('/api/agent/sessions/:sessionId/queue', async (c) => {
      const sessionId = c.req.param('sessionId');
      const body = (await c.req.json().catch(() => ({}))) as { message?: string };
      const message = typeof body?.message === 'string' ? body.message.trim() : '';
      if (!message) {
        return formatBusinessErrorResponse(
          c,
          new BusinessError('E_INVALID_INPUT', '队列消息不能为空', 'VALIDATION'),
          'AGENT_QUEUE_ADD'
        );
      }
      const res = await deps.server.queueAgentAdd({ sessionId, message });
      if (!isOk(res)) {
        return formatBusinessErrorResponse(c, res.error, 'AGENT_QUEUE_ADD');
      }
      return c.json(res.value);
    })
    .delete('/api/agent/sessions/:sessionId/queue/:queuedId', async (c) => {
      const sessionId = c.req.param('sessionId');
      const queuedSubmissionId = c.req.param('queuedId');
      const res = await deps.server.deleteAgentQueueItem({
        sessionId,
        queuedSubmissionId,
      });
      if (!isOk(res)) {
        return formatBusinessErrorResponse(c, res.error, 'AGENT_QUEUE_DELETE');
      }
      return c.json({ ok: true });
    })
    .post('/api/agent/sessions/:sessionId/queue/start', async (c) => {
      const sessionId = c.req.param('sessionId');
      const body = (await c.req.json().catch(() => ({}))) as {
        queuedSubmissionId?: string;
      };
      const res = await deps.server.startAgentQueue({
        sessionId,
        ...(body.queuedSubmissionId ? { queuedSubmissionId: body.queuedSubmissionId } : {}),
      });
      if (!isOk(res)) {
        return formatBusinessErrorResponse(c, res.error, 'AGENT_QUEUE_START');
      }
      return c.json({ ok: true });
    })
    .get('/api/agent/tools', (c) => {
      // 注册表工具名探测：前端固定任务发送前预检，缺失直接提示重启网关，不浪费模型轮次。
      return c.json({ tools: deps.server.toolRegistry.list().map((tool) => tool.name) });
    })
    .route('/', createAgentRuntimeRoutes(deps))
    .all('/mcp/session/:token', async (c) => {
      // 会话级工具 MCP 桥（ACP 会话挂载；token 未知即 404，不泄漏）。
      return deps.server.sessionToolBridge.handleRequest(c.req.param('token'), c.req.raw);
    });
}
