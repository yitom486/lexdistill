import type { AcpClientCallbacks } from '@yitom/acp-client';
import { z } from 'zod';
import { DEFAULT_RUNTIME_ID } from '../../runtime/router/runtime-catalog.js';

const approval = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  serverName: z.string().min(1),
  mode: z.literal('form'),
  _meta: z.object({
    codex_approval_kind: z.literal('mcp_tool_call'),
    tool_name: z.string().min(1),
  }),
  requestedSchema: z.object({ type: z.literal('object'), properties: z.object({}).strict() }).strict(),
});

type Decide = (session: string, server: string, tool: string, signal: AbortSignal) => boolean | Promise<boolean>;

/** Native CLI requests one-shot approval through elicitation, not session/request_permission. */
export function nativeMcpCallbacks(runtimeId: string, decide: Decide): AcpClientCallbacks {
  if (runtimeId !== DEFAULT_RUNTIME_ID && runtimeId !== 'custom') return {};
  const turns = new Map<string, string>();
  return {
    onNativeNotification({ sessionId, method, params }) {
      if (!sessionId) return;
      if (method === 'thread/closed' || (method === 'error' && !params.willRetry)) {
        turns.delete(sessionId);
        return;
      }
      if (method !== 'turn/started' && method !== 'turn/completed') return;
      const id = (params.turn as { id?: unknown } | undefined)?.id;
      if (params.threadId !== sessionId || typeof id !== 'string' || !id) return;
      if (method === 'turn/started') turns.set(sessionId, id);
      else if (turns.get(sessionId) === id) turns.delete(sessionId);
    },
    async onElicitationRequest({ sessionId, mode, params, signal }) {
      const request = approval.safeParse(params);
      if (!sessionId || mode !== 'form' || !request.success || request.data.threadId !== sessionId) {
        return { action: 'cancel' };
      }
      const { serverName, turnId, _meta } = request.data;
      const active = () => !signal.aborted && turns.get(sessionId) === turnId;
      if (!active() || !await decide(sessionId, serverName, _meta.tool_name, signal) || !active()) {
        return { action: 'cancel' };
      }
      return { action: 'accept', content: {} };
    },
  };
}
