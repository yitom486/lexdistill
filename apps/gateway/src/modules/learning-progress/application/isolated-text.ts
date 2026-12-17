import { resolveAgentFirstMessage, type AgentAdapter, type AgentSession, type AgentImageAttachment } from '@lexdistill/agent-runtime';
import { BusinessError, generateId } from '@lexdistill/shared';

interface TextTurn {
  attachments?: AgentImageAttachment[];
  select: () => AgentAdapter | Promise<AgentAdapter>;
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

export const TEXT_TURN_LIMIT_MS = 120_000;
export const TEXT_CLEANUP_LIMIT_MS = 10_000;
const limit = 128 * 1024;
const failure = (code: string, message: string) => new BusinessError(code, message, 'AGENT_RUNTIME');
const cancelled = () => failure('E_TEXT_CANCELLED', '本次模型请求已取消。');

async function confirmed(action: () => Promise<boolean>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([action(), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), ms); })]);
  } catch { return false; }
  finally { clearTimeout(timer); }
}

async function collect(session: AgentSession, input: TextTurn, stopped: () => void, terminal: () => void) {
  const message = resolveAgentFirstMessage(session, input.systemPrompt, input.message);
  let text = '';
  for await (const event of session.send({ message, ...(input.attachments ? { attachments: input.attachments } : {}) })) {
    stopped();
    switch (event.type) {
      case 'ERROR':
        terminal();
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
  let stop: (cause: BusinessError) => void;
  let cause: BusinessError | undefined;
  const abort = new Promise<never>((_, reject) => {
    stop = error => { cause ??= error; reject(cause); };
  });
  const check = () => { if (cause) throw cause; };
  const onCancel = () => stop(cancelled());
  signal?.addEventListener('abort', onCancel, { once: true });
  const timer = setTimeout(() => stop(failure('E_TEXT_TIMEOUT', '模型请求超时，本次结果未采用。')), timeoutMs);
  let opening: ReturnType<AgentAdapter['createSession']> | undefined;
  let active: AgentSession | undefined;
  try {
    const adapter = await Promise.race([Promise.resolve().then(input.select), abort]);
    check();
    opening = adapter.createSession({
      sessionId: generateId('text'), userId: input.userId, systemPrompt: input.systemPrompt,
      codeMode: 'off', tools: [], ephemeral: true, approvalPolicy: 'on-request',
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
    });
    const ready = await Promise.race([opening, abort]);
    check();
    if (!ready.ok) throw ready.error;
    input.beforeSend?.();
    check();
    active = ready.value;
    const response = await Promise.race([collect(active, input, check, () => { active = undefined; }), abort]);
    check();
    return response;
  } catch (e) {
    if (e instanceof BusinessError) throw e;
    throw failure('E_TEXT_TURN', '模型请求失败，本次结果未采用。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onCancel);
    const running = active;
    const stopped = !running || await confirmed(async () => (await running.interrupt()).ok, cleanupMs);
    // Bind cleanup to the opening promise too. If it arrives after the grace
    // period, the session is still closed and will never receive a prompt.
    const created = opening;
    const closed = !created || await confirmed(async () => {
      const result = await created;
      return !result.ok || (await result.value.close()).ok;
    }, cleanupMs);
    if (!closed) throw failure('E_TEXT_CLEANUP', '未确认模型会话已释放，请先核对运行状态。');
    if (!stopped) throw failure('E_TEXT_STOP_UNCONFIRMED', '引擎未确认停止，结果已弃用，请先核对运行状态。');
    if (!cause && signal?.aborted) throw cancelled();
  }
}
