import type { AgentImageAttachment } from '@lexdistill/agent-runtime';
import { BusinessError } from '@lexdistill/shared';
import { z } from 'zod';
import { TurnForgeClient } from './client.js';
import type { HostOptions } from './process.js';

import { fitsNativeInput, imageInputSize } from '../acp/input-size.js';
export function fitsNativeChapter(prompt: string, pages: readonly AgentImageAttachment[] = []) {
  return fitsNativeInput(imageInputSize(prompt, pages));
}

const endpoint = z
  .object({
    name: z.string(),
    type: z.literal('http'),
    url: z.string(),
    default_tools_approval_mode: z.literal('approve'),
    tools: z.record(z.string().min(1), z.object({ approval_mode: z.literal('approve') }).strict()),
  })
  .strict();

type Activity = { type: string; role?: string; text?: string };
export async function openNativeChapter(
  host: HostOptions,
  index: number,
  servers: unknown,
  selection: { model?: string; effort?: string },
  signal: AbortSignal,
  allows: (session: string, server: string, tool: string) => boolean,
) {
  const parsed = z.tuple([endpoint]).safeParse(servers);
  if (!parsed.success || parsed.data[0].name !== 'lexdistill-textbook-w' + index) {
    throw new BusinessError('E_MCP_REJECTED', '章节与工具端点不匹配。', 'AGENT_RUNTIME');
  }
  const server = parsed.data[0];
  let update: ((event: Activity) => void) | undefined;
  const client = new TurnForgeClient(host, {
    onSessionEvent: (event) => update?.(event),
    onSessionUpdate() {},
    onLog() {},
    onStderrLine() {},
    onPermissionRequest: async ({ sessionId, mcpToolName, allowOptionId }) => {
      if (
        !sessionId ||
        !mcpToolName ||
        !allowOptionId ||
        !update ||
        !allows(sessionId, server.name, mcpToolName)
      )
        return { outcome: 'cancelled' };
      return { outcome: 'selected', optionId: allowOptionId };
    },
  });
  const opened = await client.createSession(
    {
      signal,
      selection: {
        ephemeral: true,
        ...(selection.model ? { model: selection.model } : {}),
        ...(selection.effort ? { effort: selection.effort } : {}),
      },
    },
    { index, url: server.url },
  );
  if (!opened.ok) throw new BusinessError(opened.error.code, opened.error.message, 'AGENT_RUNTIME');
  const handle = opened.value;
  if (!handle.cancel || !handle.close) {
    await client.disconnect();
    throw new BusinessError('E_ACP_CONFIG', '章节会话缺少停止或关闭能力。', 'AGENT_RUNTIME');
  }
  return {
    sessionId: handle.sessionId,
    prompt: handle.prompt.bind(handle),
    cancel: handle.cancel.bind(handle),
    close: (handle.delete ?? handle.close).bind(handle),
    subscribe(fn: (event: Activity) => void) {
      update = fn;
      return () => {
        update = undefined;
      };
    },
  };
}
export type NativeChapterSession = Awaited<ReturnType<typeof openNativeChapter>>;
