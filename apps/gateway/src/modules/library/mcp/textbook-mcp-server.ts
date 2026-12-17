/**
 * 教材 MCP 服务（标准 @modelcontextprotocol/sdk，不自写协议）。
 *
 * 挂载：Hono `POST|GET|DELETE /mcp/textbook/:taskToken/w/:workerIndex/:key`，
 * 每个任务每个 Worker 一个独立端点 + 独立 McpServer/transport 实例。
 * 任务结束即删实例，其后请求 404；取消即撤销作用域，残留调用被拒绝。
 *
 * 工具清单映射 PDF 清点和正文六类内容工具；模型侧看到的工具名以 MCP 声明为准
 *（`write_grammar` 等），与原生 `library.*` 名称解耦。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  TextbookContentOperationSchemas,
  type TextbookContentKind,
} from '@lexdistill/document-model';
import { BusinessError, err, translateToBusinessError, type Result } from '@lexdistill/shared';
import type { BufferedContentReceipt } from '../tools/lesson-content-buffer.js';
import { readTools, type ReadTool } from '../tools/chapter-reader.js';
import { inventorySchema } from '../tools/pdf-inventory.js';
import { McpChapterScope, type McpChapterAssignment } from './textbook-mcp-scope.js';
import type { ContentRepository } from '../ports.js';

type ToolKind = TextbookContentKind | 'inventory';
const TOOL_NAMES: Record<ToolKind, string> = {
  inventory: 'inventory_pages',
  grammar: 'write_grammar',
  vocabulary: 'write_vocabulary',
  exercises: 'write_exercises',
  articles: 'write_articles',
  sentences: 'write_sentences',
  material: 'write_material',
};

const TOOL_DESCRIPTIONS: Record<ToolKind, string> = {
  inventory: 'PDF 专用。写入前先逐页清点原文。每项给一段能在该条内容中找到的原文，不能以数量或题号代替。groups 为空数组可查缺项。',
  grammar: '提交本章知识点、用法或发音知识（title/explanation/examples）。只填写内容。',
  vocabulary: '提交本章词汇（word/reading/meaning/level 等；可选 usage 本课用法、contextNote 本课取义说明）。只填写内容。',
  exercises: '提交本章练习（type/prompt/answer 等）。选择题 answer 填完整选项文字，PDF 原题逐题在 explanation 说明具体依据。只填写内容，新增练习标注 source=AI。',
  articles: '提交本章完整文章或会话（text/translation）。若内容为会话对白，正文按每行「说话人：台词」标准格式保留角色名（如「ミラー：...」），译文按对应的「说话人：译文」逐行对齐，以便系统进行角色切片与双角色朗读。没有文章不用调用。',
  sentences: '提交本章可独立学习的句子或单句对白。若为对话，可填写 speaker（说话人姓名或身份）。没有句子不用调用。',
  material: '提交本章的一份整理材料（text）。没有材料不用调用。',
};

type RpcId = string | number;

export interface McpTextbookEndpointDeps {
  repo: ContentRepository;
  onToolCall?: (info: { taskToken: string; workerIndex: number; tool: string; lessonId: string }) => void;
}

interface WorkerEndpoint {
  path: string;
  ready: Promise<boolean>;
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  /** 当前章节作用域；只在 ask 间隙切换。 */
  current: McpChapterScope | null;
  assignment: McpChapterAssignment | null;
}

interface TaskEntry {
  userId: string;
  documentId: string;
  workers: WorkerEndpoint[];
  revoked: boolean;
}

/** 任务级 MCP 注册表：端点隔离＋作用域切换＋任务结束清理。 */
export class TextbookMcpRegistry {
  private readonly tasks = new Map<string, TaskEntry>();

  constructor(private readonly deps: McpTextbookEndpointDeps) {}

  /** 建任务：生成不可猜 token 与每 Worker 独立端点。返回各 Worker 的相对路径。 */
  createTask(userId: string, documentId: string, workerCount: number): { taskToken: string; workerPaths: string[] } {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const taskToken = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const workers: WorkerEndpoint[] = [];
    const workerPaths: string[] = [];
    for (let index = 0; index < workerCount; index++) {
      const worker = this.createWorker(taskToken, index);
      workers.push(worker);
      workerPaths.push(worker.path);
    }
    this.tasks.set(taskToken, { userId, documentId, workers, revoked: false });
    return { taskToken, workerPaths };
  }

  private createWorker(taskToken: string, index: number): WorkerEndpoint {
    const server = new McpServer({ name: 'lexdistill-textbook', version: '1.0.0' });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
    const path = `/mcp/textbook/${taskToken}/w/${index}/${randomUUID()}`;
    const entry: WorkerEndpoint = {
      server, transport, path, current: null, assignment: null,
      // The SDK requires all tool capabilities to be registered before connecting.
      ready: Promise.resolve().then(() => server.connect(transport)).then(() => true, () => false),
    };
    this.registerTools(entry, taskToken, index);
    return entry;
  }

  workerPath(taskToken: string, index: number) {
    return this.tasks.get(taskToken)?.workers[index]?.path;
  }

  async renewWorker(taskToken: string, index: number) {
    const task = this.tasks.get(taskToken);
    const old = task?.workers[index];
    if (!task || !old || task.revoked) throw new BusinessError('E_MCP_MISSING', '章节端点已失效。', 'AGENT_RUNTIME');
    old.current?.revoke();
    // Remove the old URL before awaiting transport shutdown. No old request can reach the new scope.
    const next = this.createWorker(taskToken, index);
    task.workers[index] = next;
    await old.ready;
    await old.server.close();
    if (!await next.ready) throw new BusinessError('E_MCP_MISSING', '新章节端点连接失败。', 'AGENT_RUNTIME');
    if (task.revoked || task.workers[index] !== next) {
      await next.server.close();
      throw new BusinessError('E_MCP_MISSING', '章节端点已撤销。', 'AGENT_RUNTIME');
    }
    return next.path;
  }

  /** ask 间隙把某 Worker 切到新章节作用域；旧作用域同时撤销。 */
  setChapter(taskToken: string, workerIndex: number, assignment: McpChapterAssignment): McpChapterScope | undefined {
    const task = this.tasks.get(taskToken);
    if (!task || task.revoked) return undefined;
    if (assignment.userId !== task.userId || assignment.documentId !== task.documentId) return undefined;
    const worker = task.workers[workerIndex];
    if (!worker) return undefined;
    worker.current?.revoke();
    const scope = new McpChapterScope(this.deps.repo, assignment);
    worker.current = scope;
    worker.assignment = assignment;
    return scope;
  }

  /** 测试/诊断接缝：取某 Worker 当前作用域（生产按 ask 间隙推进）。 */
  getScope(taskToken: string, workerIndex: number): McpChapterScope | undefined {
    const task = this.tasks.get(taskToken);
    const worker = task && !task.revoked ? task.workers[workerIndex] : undefined;
    return worker?.current ?? undefined;
  }

  async revokeTask(taskToken: string): Promise<void> {
    const task = this.tasks.get(taskToken);
    if (!task) return;
    task.revoked = true;
    for (const worker of task.workers) worker.current?.revoke();
    this.tasks.delete(taskToken);
    const releases = await Promise.allSettled(task.workers.map(async worker => {
      await worker.ready;
      await worker.server.close();
    }));
    if (releases.some(result => result.status === 'rejected')) {
      throw new BusinessError('E_MCP_CLOSE', '教材工具端点未确认释放。', 'AGENT_RUNTIME');
    }
  }

  /** Hono 入口：按路径定位端点实例并委托 SDK transport。 */
  async handleRequest(taskToken: string, workerIndex: number, req: Request): Promise<Response> {
    const task = this.tasks.get(taskToken);
    const worker = task && !task.revoked ? task.workers[workerIndex] : undefined;
    if (!worker || new URL(req.url).pathname !== worker.path) return Response.json({ error: '未知的教材任务端点' }, { status: 404 });
    try {
      if (!await worker.ready) return Response.json({ error: '教材工具连接失败' }, { status: 503 });
      if (task?.revoked || task?.workers[workerIndex] !== worker) {
        return Response.json({ error: '未知的教材任务端点' }, { status: 404 });
      }
      return await worker.transport.handleRequest(req);
    } catch (cause) {
      const error = cause instanceof BusinessError ? cause : translateToBusinessError(cause, { category: 'TOOL_EXECUTION', fallbackMessage: '教材工具服务异常' });
      return Response.json({ error: error.userMessage, code: error.code }, { status: 500 });
    }
  }

  private registerTools(entry: WorkerEndpoint, taskToken: string, workerIndex: number): void {
    for (const name of Object.keys(readTools) as ReadTool[]) {
      const tool = readTools[name];
      entry.server.registerTool(name, {
        description: tool.description, inputSchema: tool.schema.shape as Record<string, z.ZodTypeAny>,
      }, async (args: Record<string, unknown>, extra: { signal: AbortSignal }) => {
        const scope = entry.current;
        const snapshot = scope?.snapshot();
        const failed = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
        const active = () => {
          const task = this.tasks.get(taskToken);
          return task && !task.revoked && task.workers[workerIndex] === entry && entry.current === scope &&
            scope && snapshot && scope.isCurrent(snapshot) && !scope.submission.closed &&
            !scope.assignment.signal?.aborted && !extra.signal.aborted;
        };
        if (!scope || !active()) return failed('章节端点已失效。');
        try {
          const content: Array<{ type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string }> = [];
          if (name === 'inspect_saved_content') {
            const { kind, offset = 0 } = readTools.inspect_saved_content.schema.parse(args);
            const result = await scope.submission.execute(kind, { action: 'read' }, null);
            if (!result.ok) return failed(result.error.userMessage);
            const { items, progress } = result.value;
            content.push({ type: 'text', text: JSON.stringify({ kind, offset, total: items.length,
              items: items.slice(offset, offset + 10), progress }) });
          } else {
            const { reader, signal } = scope.assignment;
            if (!reader) return failed('本章没有可查阅的原书。');
            const { png, ...info } = await reader.read(name, args, signal ? AbortSignal.any([extra.signal, signal]) : extra.signal);
            content.push({ type: 'text', text: JSON.stringify(info) });
            if (png) content.push({ type: 'image', mimeType: 'image/png', data: Buffer.from(png).toString('base64') });
          }
          if (!active()) return failed('章节端点已失效。');
          this.deps.onToolCall?.({ taskToken, workerIndex, tool: name, lessonId: scope.assignment.lessonId });
          return { content };
        } catch {
          return failed('本次查阅失败，请检查页码、工具参数、剩余预算或 PDF 组件。');
        }
      });
    }
    for (const kind of Object.keys(TOOL_NAMES) as ToolKind[]) {
      // 操作 schema 带 superRefine（ZodEffects）：取内层 object 的 shape 做模型可见声明，
      // 跨包实例时避免 instanceof z.ZodEffects 失效；完整校验仍在 handler 内用原 schema 执行。
      const operation = kind === 'inventory' ? inventorySchema : TextbookContentOperationSchemas[kind];
      const inner =
        '_def' in operation &&
        (operation._def as { typeName?: string }).typeName === 'ZodEffects' &&
        'innerType' in operation &&
        typeof (operation as { innerType?: unknown }).innerType === 'function'
          ? (operation as { innerType: () => unknown }).innerType()
          : operation;
      const shape = (inner as z.ZodObject<Record<string, z.ZodTypeAny>>).shape;
      entry.server.registerTool(
        TOOL_NAMES[kind],
        { description: TOOL_DESCRIPTIONS[kind], inputSchema: shape },
        async (args: Record<string, unknown>, extra?: { requestId?: unknown; signal?: AbortSignal }) => {
          if (this.tasks.get(taskToken)?.workers[workerIndex] !== entry) {
            return { content: [{ type: 'text' as const, text: '章节端点已失效。' }], isError: true };
          }
          const outcome = await this.executeTool(taskToken, workerIndex, kind, args, extra);
          if (!outcome.ok) {
            return { content: [{ type: 'text' as const, text: outcome.error.userMessage }], isError: true };
          }
          return { content: [{ type: 'text' as const, text: JSON.stringify(outcome.value) }] };
        },
      );
    }
  }

  private async executeTool(
    taskToken: string,
    workerIndex: number,
    kind: ToolKind,
    args: Record<string, unknown>,
    extra?: { requestId?: unknown; signal?: AbortSignal },
  ): Promise<Result<BufferedContentReceipt, BusinessError>> {
    const task = this.tasks.get(taskToken);
    const worker = task && !task.revoked ? task.workers[workerIndex] : undefined;
    // 入场瞬间捕获不可变快照；其后切换/撤销不再影响本次判定。
    const snapshot = worker?.current?.snapshot();
    const scope = worker?.current;
    if (!task || !worker || !scope || !snapshot) {
      return err(new BusinessError('E_SUBMISSION_SCOPE_INVALID', '本次课程处理已经结束，迟到调用已拒绝', 'VALIDATION'));
    }
    if (extra?.signal?.aborted) {
      return err(new BusinessError('E_CANCELLED', '本次课程处理已经结束，迟到调用已拒绝', 'VALIDATION'));
    }
    if (!scope.isCurrent(snapshot)) {
      return err(new BusinessError('E_SUBMISSION_SCOPE_INVALID', '本次课程处理已经结束，迟到调用已拒绝', 'VALIDATION'));
    }
    const rpcId = typeof extra?.requestId === 'string' || typeof extra?.requestId === 'number' ? (extra.requestId as RpcId) : null;
    const result = await scope.submission.execute(kind, args, rpcId);
    if (!result.ok) return result;
    // 执行收尾复核：处理期间被撤销/切换，本次结果作废（不污染）。
    if (!scope.isCurrent(snapshot)) {
      return err(new BusinessError('E_SUBMISSION_SCOPE_INVALID', '本次课程处理已经结束，迟到调用已拒绝', 'VALIDATION'));
    }
    this.deps.onToolCall?.({ taskToken, workerIndex, tool: TOOL_NAMES[kind], lessonId: scope.assignment.lessonId });
    return result;
  }
}
