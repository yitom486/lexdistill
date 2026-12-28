import { resolveAgentFirstMessage } from '@lexdistill/agent-runtime';
import { fitsNativeInput } from './input-size.js';
import { importTiming } from './import-timing.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentPool, SessionLease } from 'agentpools';
import type { AgentAdapter, AgentSession, CreateSessionOptions } from '@lexdistill/agent-runtime';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { DEFAULT_RUNTIME_ID } from '../../runtime/router/runtime-catalog.js';

type Engine = { program: string; args: string[] };
declare const __LEXDISTILL_BUNDLED_ENGINE__: boolean;
export function importEngine(): Engine {
  const compiled = typeof __LEXDISTILL_BUNDLED_ENGINE__ !== 'undefined' && __LEXDISTILL_BUNDLED_ENGINE__;
  return {
    program: process.execPath,
    args: compiled ? ['--acp-engine'] : [require.resolve('@yitom/acp-client/sidecar')],
  };
}

const failure = (code: string, message: string) => new BusinessError(code, message, 'AGENT_RUNTIME');
const unsupported = async () => err(failure('E_IMPORT_UNSUPPORTED', '试卷识别只支持一次性图片请求。'));
const cleanup = () => failure('E_TEXT_CLEANUP', '未确认试卷识别资源已释放，请核对运行状态。');
const uncertain = () => failure('E_TEXT_STOP_UNCONFIRMED', '引擎未确认试卷请求已停止，未采用本次结果。');

async function release(cwd: string, pool?: AgentPool, lease?: SessionLease) {
  const start = performance.now();
  let safe = true;
  try {
    await lease?.finish();
  } catch {
    safe = false;
  }
  if (pool) {
    try {
      const report = await pool.close({ force: true });
      if (!report.closed || report.closeErrors.length || report.panickedWorkers) safe = false;
    } catch {
      safe = false;
    }
  }
  try {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    safe = false;
  }
  importTiming('release', start);
  return safe ? ok(undefined) : err(cleanup());
}

// One page group owns one process, one fresh lease and one temporary workspace.
// The assessment service owns the deadline, model selection, consent and receipt.
function session(
  options: CreateSessionOptions,
  cwd: string,
  pool: AgentPool,
  lease: SessionLease,
): AgentSession {
  const terminal = Promise.withResolvers<boolean>();
  let sent = false;
  let stopping = false;
  let closing: ReturnType<typeof release> | undefined;
  return {
    sessionId: options.sessionId,
    submitApproval: unsupported,
    submitToolResult: unsupported,
    steer: unsupported,
    async *send(input) {
      if (sent || closing || !input.attachments?.length || input.audioAttachments?.length) {
        yield { type: 'ERROR', error: failure('E_IMPORT_INPUT', '试卷请求无效，请重新预览。') };
        return;
      }
      sent = true;
      let confirmed = false;
      let refused: BusinessError | undefined;
      const start = performance.now();
      // This is a single response. Await ask immediately so a native failure
      // cannot race a pending stream read and produce an unhandled rejection.
      const observe = () => {
        for (const event of lease.drainEvents()) {
          if (event.kind === 'cancelled') confirmed = true;
          // ACP activity details are the update kind followed by an optional title.
          const kind = event.detail?.split(':', 1)[0];
          if (
            !refused &&
            event.kind === 'activity' &&
            (kind === 'tool_call' || kind === 'tool_call_update')
          ) {
            refused = failure('E_TEXT_TOOLS', '识别请求不允许调用工具。');
          }
        }
      };
      const watch = setInterval(() => {
        try {
          observe();
        } catch {
          refused = uncertain();
        }
        if (refused && !stopping) {
          stopping = true;
          lease.cancel();
        }
      }, 25);
      try {
        const result = await lease.ask({
          content: [
            {
              type: 'text',
              text: [options.systemPrompt?.trim(), input.message].filter(Boolean).join('\n\n'),
            },
            ...input.attachments.map(({ png }) => ({
              type: 'image',
              mimeType: 'image/png',
              data: Buffer.from(png).toString('base64'),
            })),
          ],
        });
        // A short response can include tool events and end between two ticks.
        observe();
        importTiming('prompt', start);
        terminal.resolve(false);
        if (refused) yield { type: 'ERROR', error: refused };
        else if (stopping) yield { type: 'ERROR', error: uncertain() };
        else if (result.stopReason !== 'end_turn') {
          yield { type: 'ERROR', error: failure('E_TEXT_INCOMPLETE', '试卷识别未完整结束。') };
        } else yield { type: 'COMPLETED', finalOutput: result.text };
      } catch {
        try {
          observe();
        } catch {
          confirmed = false;
        }
        terminal.resolve(confirmed);
        yield {
          type: 'ERROR',
          error: confirmed ? (refused ?? failure('E_TEXT_CANCELLED', '试卷请求已取消。')) : uncertain(),
        };
      } finally {
        clearInterval(watch);
        terminal.resolve(confirmed);
      }
    },
    async interrupt() {
      if (!sent) return ok(undefined);
      if (!stopping) {
        stopping = true;
        lease.cancel();
      }
      return (await terminal.promise) ? ok(undefined) : err(uncertain());
    },
    close() {
      return (closing ??= release(cwd, pool, lease));
    },
  };
}

type ImportOwner = Pick<import('./acp-adapter-pool.js').AcpAdapterPool, 'createImageAdapter'>;
async function releaseNative(scope: { close(): Promise<void> }, cwd: string) {
  let clean = true;
  try {
    await scope.close();
  } catch {
    clean = false;
  }
  const released = await release(cwd);
  return clean ? released : err(cleanup());
}

function singleImageSession(
  session: AgentSession,
  options: CreateSessionOptions,
  release: () => ReturnType<typeof releaseNative>,
): AgentSession {
  let sent = false;
  let closing: ReturnType<typeof releaseNative> | undefined;
  return {
    sessionId: session.sessionId,
    submitApproval: unsupported,
    submitToolResult: unsupported,
    steer: unsupported,
    async *send(input) {
      if (
        sent ||
        closing ||
        !input.attachments?.length ||
        input.attachments.some((page) => !page.png.byteLength) ||
        input.audioAttachments?.length ||
        input.attachments.length !== options.imageInput?.images
      ) {
        yield { type: 'ERROR', error: failure('E_IMPORT_INPUT', '试卷请求无效，请重新预览。') };
        return;
      }
      sent = true;
      const message = resolveAgentFirstMessage(session, options.systemPrompt ?? '', input.message);
      yield* session.send({ ...input, message });
    },
    interrupt: () => session.interrupt(),
    close() {
      return (closing ??= release());
    },
  };
}

export function pdfImportAdapter(engine: Engine, desktop?: ImportOwner): AgentAdapter {
  return {
    id: DEFAULT_RUNTIME_ID,
    name: 'PDF Import',
    supportsImageInput: () => true,
    resumeSession: unsupported,
    async createSession(options) {
      if (
        !options.model ||
        !options.ephemeral ||
        options.tools?.length ||
        options.codeMode !== 'off' ||
        options.resumeThreadId
      ) {
        return unsupported();
      }
      const start = performance.now();
      const cwd = await mkdtemp(join(tmpdir(), 'lex-exam-engine-'));
      let pool: AgentPool | undefined;
      let native;
      try {
        native =
          options.imageInput && fitsNativeInput(options.imageInput)
            ? desktop?.createImageAdapter(cwd)
            : undefined;
        if (native) {
          const scope = native;
          const ready = await scope.adapter.createSession(options);
          if (!ready.ok) {
            const clean = await releaseNative(scope, cwd);
            return clean.ok ? ready : clean;
          }
          return ok(singleImageSession(ready.value, options, () => releaseNative(scope, cwd)));
        }

        const { AgentPool } = await import('agentpools');
        pool = new AgentPool({
          apiVersion: 2,
          agents: [
            {
              runtime: 'acpEngine',
              ...engine,
              engineRuntime: DEFAULT_RUNTIME_ID,
              cwd,
              model: options.model,
              ...(options.effort ? { effort: options.effort } : {}),
              codeMode: false,
              ephemeral: true,
              autoApprovePermissions: false,
              mcpServers: [],
              hostCapabilities: { readTextFile: false, writeTextFile: false, terminal: false },
              terminalEnv: { policy: 'minimal' },
              nativeOptions: {
                ephemeral: true,
                model: options.model,
                sandbox: 'read-only',
                approvalPolicy: 'on-request',
              },
              timeouts: { handshakeMs: 15000, promptMs: 130000, closeMs: 4000 },
            },
          ],
        });
        const lease = await pool.acquireFresh();
        importTiming('open', start);
        return ok(session(options, cwd, pool, lease));
      } catch {
        const closed = native ? await releaseNative(native, cwd) : await release(cwd, pool);
        return err(
          closed.ok ? failure('E_IMPORT_ENGINE', '试卷引擎无法启动或未确认所选模型和思考深度。') : cleanup(),
        );
      }
    },
  };
}
