import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { z } from 'zod';

const id = z.number().int().positive().safe();
const event = z.discriminatedUnion('event', [
  z.object({ event: z.literal('activity'), turn: id }).strict(),
  z
    .object({
      event: z.literal('permission'),
      turn: id,
      ticket: z.string().uuid(),
      title: z.string().min(1).max(512),
      warning: z.string().max(512).nullable(),
      confirm: z.boolean(),
      scope: z.string().uuid().nullable(),
    })
    .strict(),
  z.object({ event: z.literal('text'), turn: id, text: z.string() }).strict(),
  z.object({ event: z.literal('thought'), turn: id, text: z.string() }).strict(),
  z
    .object({
      event: z.literal('usage'),
      turn: id,
      used: z.number().int().nonnegative(),
      size: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      event: z.literal('approval'),
      turn: id,
      ticket: z.string().uuid(),
      tool: z.string().min(1).max(512),
    })
    .strict(),
]);
const response = z.union([
  event,
  z.object({ id, ok: z.literal(true), value: z.unknown() }).strict(),
  z.object({ id, ok: z.literal(false), code: z.string().regex(/^E_ACP_[A-Z_]{1,32}$/) }).strict(),
]);
export type NativeEvent = z.infer<typeof event>;
export type Result<T = unknown> = { ok: true; value: T } | ReturnType<typeof failure>;
const errors: Record<string, string> = {
  E_ACP_MISSING: '找不到所选模型的 CLI，请检查桌面程序可用的 PATH。',
  E_ACP_MCP_UNSUPPORTED: '运行时未声明 HTTP MCP 支持，本次没有发送模型请求。',
  E_ACP_LOGIN: '需要先在所选运行时登录。',
  E_ACP_CONFIG: '模型、思考深度、权限或工具配置未获运行时确认。',
  E_ACP_RESTORE_UNCONFIRMED: '原会话未能恢复，本轮没有发送。',
  E_ACP_TIMEOUT: '等待原生运行时超时。',
  E_ACP_RATE_LIMIT: '运行时限流，已停止新请求。',
  E_ACP_PROVIDER_FAILED: '模型报告本轮失败，未自动重发。请检查额度与模型配置。',
  E_ACP_INPUT: '原生运行时无法接收本次输入，请检查附件类型和大小。',
  E_ACP_BUSY: '原生会话正忙。',
};

export function failure(code = 'E_ACP_RUNTIME') {
  return { ok: false as const, error: { code, message: errors[code] ?? '原生 Agent 未确认操作。' } };
}

export interface HostOptions {
  executable: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  requireImage?: boolean;
  plugin?: { id: string; command: string; args: readonly string[] };
}
type Pending = {
  timer: ReturnType<typeof setTimeout>;
  done: (value: Result) => void;
  update?: ((event: NativeEvent) => void) | undefined;
};

const limit = 9 * 1024 * 1024;

// One child owns one provider connection. Only the packaged parent supplies the path.
// Standard error can contain provider data and is deliberately not forwarded.
export class NativeProcess {
  private readonly child;
  private sequence = 0;
  private readonly pending = new Map<number, Pending>();
  private buffer = '';
  private stopped = false;
  readonly exited: Promise<boolean>;

  constructor({ executable, cwd, env, plugin }: HostOptions) {
    if (!isAbsolute(executable) || !isAbsolute(cwd)) throw new Error('桌面运行时路径无效。');
    const argv = ['--agent-stdio', ...(plugin ? [plugin.id, plugin.command, ...plugin.args] : [])];
    const child = (this.child = spawn(executable, argv, {
      env,
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    }));
    this.exited = new Promise((resolve) => {
      child.once('close', (code) => {
        this.stop();
        resolve(code === 0);
      });
    });
    child.on('error', () => this.stop());
    child.stdin.on('error', () => this.stop());
    child.stdout.on('error', () => this.stop());
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      try {
        this.receive(chunk);
      } catch {
        this.stop();
      }
    });
    child.stdout.once('end', () => this.stop());
  }

  private receive(chunk: string) {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) !== -1 && !this.stopped) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (Buffer.byteLength(line) > limit) return this.stop();
      const msg = response.parse(JSON.parse(line));
      if ('event' in msg) {
        const target = this.pending.get(msg.turn);
        if (!target?.update) return this.stop();
        target.update(msg);
      } else {
        const target = this.pending.get(msg.id);
        if (!target || (msg.ok && msg.value === undefined)) return this.stop();
        this.pending.delete(msg.id);
        clearTimeout(target.timer);
        target.done(msg.ok ? { ok: true, value: msg.value } : failure(msg.code));
      }
    }
    if (Buffer.byteLength(this.buffer) > limit) this.stop();
  }

  get live() {
    return !this.stopped;
  }

  request(command: Record<string, unknown>, timeout = 35_000, update?: (event: NativeEvent) => void) {
    const id = ++this.sequence;
    const result = new Promise<Result>((done) => {
      if (this.stopped) return done(failure('E_ACP_CLOSED'));
      if (this.pending.size >= 8) return done(failure('E_ACP_BUSY'));
      const line = JSON.stringify({ ...command, id }) + '\n';
      if (Buffer.byteLength(line) > limit) return done(failure('E_ACP_INPUT'));
      const timer = setTimeout(() => this.stop('E_ACP_TIMEOUT'), timeout);
      this.pending.set(id, { timer, done, update });
      try {
        this.child.stdin.write(line);
      } catch {
        this.stop();
      }
    });
    return { id, result };
  }

  private stop(code = 'E_ACP_CLOSED') {
    if (this.stopped) return;
    this.stopped = true;
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.done(failure(code));
    }
    this.pending.clear();
    this.buffer = '';
    this.child.stdin.end();
    // EOF normally lets Rust cancel and reap the CLI. Bound the abnormal exit path.
    const kill = setTimeout(() => this.child.kill('SIGKILL'), 6_000);
    void this.exited.then(() => clearTimeout(kill));
  }

  finish() {
    this.stop();
    return this.exited;
  }
}
