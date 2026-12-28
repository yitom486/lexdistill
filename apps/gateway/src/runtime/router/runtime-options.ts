import { AcpClient, findModelConfigOption, parseAcpConfigOptions } from '@yitom/acp-client';
import { audioSupport, type AudioPromptSupport } from '@lexdistill/shared';
import { discoverThinking } from './model-thinking.js';

/**
 * 运行时选项探测（模型/思考深度真实列表，非硬编码）。
 *
 * - 全运行时经“建会话读 configOptions”拿真实选项：解析与方言兼容全部委托
 *   acp-client（`parseAcpConfigOptions`＋`findModelConfigOption`：configId/id 双字段、
 *   category 定位、顶层 models 合成，由 SDK 在建会话时完成，网关不再手搓解析）；
 *   model / effort 的 value 直接回填 setConfigOption，来回一致；
 * - 思考档发现走网关 `model-thinking`（规则移植自下游 Inkdown：独立选项→直设，
 *   方括号变体→模型 id 改写，两者皆无→不可设；横杠 `-fast` 系速度/子型号，不算思考档）；
 * - 10 分钟缓存；无凭证/建会话失败如实返回空＋error（前端禁用并明示，不编默认值）。
 */
export interface AgentRuntimeOptionItem {
  value: string;
  label: string;
}

export interface AgentRuntimeOptions {
  models: AgentRuntimeOptionItem[];
  efforts: string[];
  /**
   * true=档位来自变体候选（仅对探针时刻的当前模型背书；换 base 后由建会话 live 解析，
   * 发前证伪跳过 effort，避免误杀）。
   */
  effortsVariant?: boolean;
  audioPromptSupport?: AudioPromptSupport;
  error?: string;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
type ProbeDeps = {
  nativeOptions?: (
    runtimeId: string,
    model: string | undefined,
    signal: AbortSignal,
  ) => Promise<AgentRuntimeOptions> | undefined;
  createClient: (runtimeId: string) => AcpClient | Promise<AcpClient>;
  disconnectClient?: ((client: AcpClient) => Promise<void>) | undefined;
};

const stale = (): AgentRuntimeOptions => ({
  models: [],
  efforts: [],
  error: '运行时配置已改变或网关正在关闭，请重新获取模型列表。',
});

interface Probe {
  result: Promise<AgentRuntimeOptions>;
  expires: number;
  readers: number;
  controller: AbortController;
}

/** One gateway owns the probes, never a learner session. Invalidation also fences late completions. */
export class RuntimeOptionsCache {
  private readonly entries = new Map<string, Probe>();
  private readonly pending = new Map<
    Promise<AgentRuntimeOptions>,
    { runtimeId: string; controller: AbortController }
  >();
  private closed = false;

  constructor(private readonly deps: ProbeDeps) {}

  private observe(key: string, entry: Probe, signal?: AbortSignal) {
    if (entry.expires !== Infinity) return entry.result;
    entry.readers++;
    if (!signal) return entry.result;
    return new Promise<AgentRuntimeOptions>((resolve, reject) => {
      const cancel = () => {
        if (--entry.readers > 0) {
          resolve(stale());
          return;
        }
        // The last waiter owns teardown. Fence stale results before allowing a fresh probe.
        if (this.entries.get(key) === entry) this.entries.delete(key);
        entry.controller.abort();
      };
      signal.addEventListener('abort', cancel, { once: true });
      entry.result.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
  }

  get(runtimeId: string, opts?: { model?: string; signal?: AbortSignal }): Promise<AgentRuntimeOptions> {
    if (this.closed || opts?.signal?.aborted) return Promise.resolve(stale());
    const key = runtimeId + '\n' + (opts?.model?.trim() ?? '');
    const now = Date.now();
    for (const [id, entry] of this.entries) if (entry.expires <= now) this.entries.delete(id);
    const cached = this.entries.get(key);
    if (cached) return this.observe(key, cached, opts?.signal);
    const controller = new AbortController();
    const probe =
      this.deps.nativeOptions?.(runtimeId, opts?.model, controller.signal) ??
      getAgentRuntimeOptions(runtimeId, this.deps, opts);
    const result = probe
      .then((value) => {
        const current = this.entries.get(key);
        if (current?.result !== result) return stale();
        // Suppress bursts of failed launches without locking out a newly signed-in user for ten minutes.
        current.expires = Date.now() + (value.error ? 5_000 : CACHE_TTL_MS);
        return value;
      })
      .catch((error) => {
        if (this.entries.get(key)?.result === result) this.entries.delete(key);
        throw error;
      })
      .finally(() => this.pending.delete(result));
    const entry = { result, expires: Infinity, controller, readers: 0 };
    this.entries.set(key, entry);
    this.pending.set(result, { runtimeId, controller });
    return this.observe(key, entry, opts?.signal);
  }

  get probingProvider() {
    for (const item of this.pending.values()) if (item.runtimeId === 'custom') return true;
    return false;
  }

  invalidateProvider() {
    for (const key of this.entries.keys()) if (key.startsWith('custom\n')) this.entries.delete(key);
  }

  async close() {
    this.closed = true;
    this.entries.clear();
    for (const { controller } of this.pending.values()) controller.abort();
    const results = await Promise.allSettled(this.pending.keys());
    if (results.some((r) => r.status === 'rejected')) throw new Error('模型选项探测未确认释放。');
  }
}

export async function modelOptions(
  handle: Pick<
    import('@lexdistill/agent-runtime').AcpSessionHandleLike,
    'configOptions' | 'setConfigOption' | 'capabilities'
  >,
  wantedModel: string,
): Promise<AgentRuntimeOptions> {
  let liveConfigOptions: unknown = handle.configOptions;
  const parsed0 = parseAcpConfigOptions(liveConfigOptions);
  const modelEntry0 = findModelConfigOption(parsed0);
  const models = (modelEntry0?.options ?? []).map((option) => ({
    value: option.value,
    label: option.name || option.value,
  }));
  if (wantedModel) {
    if (models.length > 0 && !models.some((m) => m.value === wantedModel)) {
      return { models, efforts: [], error: '所选模型在当前运行时不可用，请重新选择。' };
    }
    const setRes = await handle.setConfigOption(modelEntry0?.configId ?? 'model', wantedModel);
    if (!setRes.ok) return { models, efforts: [], error: '运行时拒绝所选模型，无法确认思考深度。' };
    const refreshed = (setRes.value as { configOptions?: unknown } | null)?.configOptions;
    if (refreshed !== undefined) liveConfigOptions = refreshed;
  }
  const parsed = parseAcpConfigOptions(liveConfigOptions);
  const modelEntry = findModelConfigOption(parsed);
  const thinking = discoverThinking(parsed, modelEntry);
  const efforts = thinking.efforts;
  return {
    models,
    efforts,
    audioPromptSupport: audioSupport(handle.capabilities?.audioPromptSupport),
    ...(thinking.variant ? { effortsVariant: true } : {}),
  };
}

export async function getAgentRuntimeOptions(
  runtimeId: string,
  deps: ProbeDeps,
  opts?: { model?: string },
): Promise<AgentRuntimeOptions> {
  const wantedModel = opts?.model?.trim() || '';
  let value: AgentRuntimeOptions;
  let client: AcpClient | null = null;
  try {
    client = await deps.createClient(runtimeId);
    const connected = await client.connect();
    if (!connected.ok) throw new Error(connected.error.message);
    const opened = await client.createSession({ mcpServers: [] });
    if (!opened.ok) throw new Error(opened.error.message);
    value = await modelOptions(opened.value, wantedModel);
  } catch (error) {
    value = { models: [], efforts: [], error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (client) {
      if (deps.disconnectClient) await deps.disconnectClient(client);
      else await client.disconnect('runtime options probed');
    }
  }
  return value;
}
