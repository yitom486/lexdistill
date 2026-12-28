import { TEXT_TURN_LIMIT_MS, TEXT_CLEANUP_LIMIT_MS } from './text-limits.js';
export { TEXT_TURN_LIMIT_MS, TEXT_CLEANUP_LIMIT_MS } from './text-limits.js';
import {
  resolveAgentFirstMessage,
  type AgentAdapter,
  type AgentSession,
  type AgentImageAttachment,
} from '@lexdistill/agent-runtime';
import { imageInputSize } from './input-size.js';
import { BusinessError, generateId } from '@lexdistill/shared';

interface TextTurn {
  attachments?: AgentImageAttachment[];
  select: (signal: AbortSignal) => AgentAdapter | Promise<AgentAdapter>;
  userId: string;
  systemPrompt: string;
  message: string;
  model?: string | undefined;
  effort?: string | undefined;
  signal?: AbortSignal | undefined;
  beforeSend?: (() => void) | undefined;
  timeoutMs?: number;
  cleanupMs?: number;
}

const limit = 128 * 1024;
const failure = (code: string, message: string) => new BusinessError(code, message, 'AGENT_RUNTIME');
const cleanupFailed = (error: unknown) =>
  error instanceof BusinessError && ['E_ACP_CLOSE', 'E_MCP_CLEANUP', 'E_TEXT_CLEANUP'].includes(error.code);
const cancelled = () => failure('E_TEXT_CANCELLED', '本次模型请求已取消。');

async function confirmed(action: () => Promise<boolean>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      action(),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function collect(session: AgentSession, input: TextTurn, stopped: () => void, terminal: () => void) {
  const message = resolveAgentFirstMessage(session, input.systemPrompt, input.message);
  let text = '';
  for await (const event of session.send({
    message,
    ...(input.attachments ? { attachments: input.attachments } : {}),
  })) {
    stopped();
    switch (event.type) {
      case 'ERROR':
        terminal();
        if (event.error.code === 'E_ACP_CANCEL_UNCONFIRMED') {
          throw failure('E_TEXT_STOP_UNCONFIRMED', '引擎未确认停止，结果已弃用，请先核对运行状态。');
        }
        throw event.error;
      case 'COMPLETED': {
        terminal();
        const output = event.finalOutput ?? text;
        if (!output.trim()) throw failure('E_TEXT_INCOMPLETE', '模型没有返回可用的文本。');
        if (output.length > limit) throw failure('E_TEXT_LIMIT', '回复超出本次请求的限制。');
        return output;
      }
      case 'TEXT_DELTA':
        text += event.delta;
        if (text.length > limit) throw failure('E_TEXT_LIMIT', '回复超出本次请求的限制。');
        break;
      case 'TOOL_CALL_REQUESTED':
      case 'TOOL_CALL_COMPLETED':
      case 'APPROVAL_REQUESTED':
      case 'APPROVAL_RESOLVED':
        throw failure('E_TEXT_TOOLS', '本次请求只接收文本，已阻止继续使用工具。');
    }
  }
  throw failure('E_TEXT_INCOMPLETE', '模型未确认完成，本次结果未采用。');
}

/** One fresh conversation, no application tools, and no reuse of the learner's chat history. */
export async function runIsolatedText(input: TextTurn): Promise<string> {
  const { signal, timeoutMs = TEXT_TURN_LIMIT_MS, cleanupMs = TEXT_CLEANUP_LIMIT_MS } = input;
  if (signal?.aborted) throw cancelled();
  const setup = new AbortController();
  let stop: (cause: BusinessError) => void;
  let cause: BusinessError | undefined;
  const abort = new Promise<never>((_, reject) => {
    stop = (error) => {
      cause ??= error;
      reject(cause);
      setup.abort();
    };
  });
  const check = () => {
    if (cause) throw cause;
  };
  const onCancel = () => stop(cancelled());
  signal?.addEventListener('abort', onCancel, { once: true });
  const timer = setTimeout(
    () => stop(failure('E_TEXT_TIMEOUT', '模型请求超时，本次结果未采用。')),
    timeoutMs,
  );
  let selecting: Promise<AgentAdapter> | undefined;
  let opening: ReturnType<AgentAdapter['createSession']> | undefined;
  let active: AgentSession | undefined;
  try {
    selecting = Promise.resolve().then(() => input.select(setup.signal));
    const adapter = await Promise.race([selecting, abort]);
    check();
    opening = adapter.createSession({
      signal: setup.signal,
      ...(input.attachments?.length
        ? {
            imageInput: imageInputSize(
              [input.systemPrompt.trim(), input.message].filter(Boolean).join('\n\n'),
              input.attachments,
            ),
          }
        : {}),
      sessionId: generateId('text'),
      userId: input.userId,
      systemPrompt: input.systemPrompt,
      codeMode: 'off',
      tools: [],
      ephemeral: true,
      approvalPolicy: 'on-request',
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
    });
    const ready = await Promise.race([opening, abort]);
    check();
    if (!ready.ok) throw ready.error;
    input.beforeSend?.();
    check();
    active = ready.value;
    const response = await Promise.race([
      collect(active, input, check, () => {
        active = undefined;
      }),
      abort,
    ]);
    check();
    return response;
  } catch (e) {
    if (cleanupFailed(e)) throw failure('E_TEXT_CLEANUP', '未确认模型相关资源已释放，请先核对运行状态。');
    if (e instanceof BusinessError) throw e;
    throw failure('E_TEXT_TURN', '模型请求失败，本次结果未采用。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onCancel);
    const probe = selecting;
    if (
      probe &&
      !opening &&
      cause &&
      !(await confirmed(
        () =>
          probe.then(
            () => true,
            (error) => !cleanupFailed(error),
          ),
        cleanupMs,
      ))
    ) {
      throw failure('E_TEXT_CLEANUP', '未确认模型探测已结束，请核对运行状态。');
    }
    const running = active;
    const stopped = !running || (await confirmed(async () => (await running.interrupt()).ok, cleanupMs));
    // Bind cleanup to the opening promise too. If it arrives after the grace
    // period, the session is still closed and will never receive a prompt.
    const created = opening;
    const closed =
      !created ||
      (await confirmed(async () => {
        const result = await created;
        return result.ok ? (await result.value.close()).ok : !cleanupFailed(result.error);
      }, cleanupMs));
    if (!closed) throw failure('E_TEXT_CLEANUP', '未确认模型会话已释放，请先核对运行状态。');
    if (!stopped) throw failure('E_TEXT_STOP_UNCONFIRMED', '引擎未确认停止，结果已弃用，请先核对运行状态。');
    if (!cause && signal?.aborted) throw cancelled();
  }
}
