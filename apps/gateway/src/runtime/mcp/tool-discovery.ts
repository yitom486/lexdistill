import type { McpServer } from '@modelcontextprotocol/server';
import type { ToolDefinition } from '@lexdistill/tool-core';
import type { Result, BusinessError } from '@lexdistill/shared';
import { z } from 'zod';
import { toolInput, toolObject } from '../../infrastructure/mcp/tool-input.js';

export const discoveryNames = ['tools.search', 'tools.describe', 'tools.execute'] as const;
export const readCodeHelp = 'Run async JavaScript for scoped reads only. Use tools.search and tools.describe first. Example: return await tools["mistakes.list"]({limit:5}); Use tools.execute for actions.';

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

function failure(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

// Per-session snapshot. Names outside the snapshot never reach the global registry.
export function createDiscovery(
  reads: ToolDefinition[], actions: ToolDefinition[], codeMode: boolean,
  invoke: (name: string, args: unknown, action: boolean, rpcId: string | number | null) => Promise<Result<unknown, BusinessError>>,
) {
  const catalog = new Map([...reads, ...actions].map(tool => [tool.name, tool]));
  if (catalog.size !== reads.length + actions.length ||
      reads.some(tool => tool.location !== 'SERVER' || tool.permission !== 'READ')) {
    throw new Error('Invalid session read scope');
  }
  const actionNames = new Set(actions.map(t => t.name));
  const route = (name: string) => codeMode && !actionNames.has(name) ? 'codemode' : 'tools.execute';
  const entries = [...catalog.values()].map(({ name, description }) => ({ name, description, via: route(name) }));
  const named = z.object({ name: z.string().min(1).max(128) });
  const read = { readOnlyHint: true };
  return (server: McpServer) => {
    server.registerTool('tools.search', {
      description: 'List session tools and how to call them. Omit query for all, or filter by name or description.',
      annotations: read, inputSchema: toolInput(z.object({ query: z.string().max(128).optional() })),
    }, async ({ query }) => {
      const term = String(query ?? '').trim().toLowerCase();
      return text(entries.filter(t => !term || (t.name + ' ' + t.description).toLowerCase().includes(term)));
    });
    server.registerTool('tools.describe', {
      description: 'Get the input schema and invocation method for one exact name from tools.search.',
      annotations: read, inputSchema: toolInput(named),
    }, async ({ name }) => {
      const tool = catalog.get(String(name));
      if (!tool) return failure('工具不在本次会话范围内。');
      const schema = toolObject(tool.schema).omit({ userId: true, tts: true });
      const inputSchema = toolInput(schema)['~standard'].jsonSchema.input({ target: 'draft-07' });
      return text({ name, description: tool.description, via: route(tool.name), inputSchema });
    });
    server.registerTool('tools.execute', {
      description: 'Call one tool marked via tools.execute with its exact name and args. Only perform actions the user requested. The host supplies identity.',
      annotations: { readOnlyHint: false },
      inputSchema: toolInput(named.extend({ args: z.record(z.unknown()) })),
    }, async ({ name, args }, { mcpReq }) => {
      const tool = catalog.get(String(name));
      if (!tool || route(tool.name) !== 'tools.execute') return failure('请按 tools.search 指定的入口调用。');
      const res = await invoke(tool.name, args, actionNames.has(tool.name), mcpReq.id ?? null);
      return res.ok ? text(res.value) : failure(res.error.userMessage);
    });
  };
}
