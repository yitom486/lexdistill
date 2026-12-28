import type { StudyCoachRepository } from './next-study.js';
import { createHash } from 'node:crypto';
import { runIsolatedText } from '../../../infrastructure/acp/isolated-text.js';
import type { AgentAdapter } from '@lexdistill/agent-runtime';
import { buildAnalysisSnapshot as buildAnalysisSnapshotUseCase } from '@lexdistill/learning';
import type { LearnerRepository, TargetLanguage } from '@lexdistill/learner-core';
import type {
  LearningAnalysisReport,
} from '@lexdistill/protocol';
import { ok, err, isOk, type Result, BusinessError, translateToBusinessError } from '@lexdistill/shared';
import {
  buildLocalRuleReport,
  generateLearningAnalysisReport,
  type AnalysisSnapshot,
} from '@lexdistill/ai-content';

/** 快照类型兼容出口：定义已迁入 ai-content，此处重出以保持 public.ts 链路不动。 */
export type { AnalysisSnapshot } from '@lexdistill/ai-content';

/**
 * P4-C：AI 学习分析能力产品化。
 *
 * 不变量：
 * - AI 结论不能直接覆盖分数/FSRS/掌握度——分析会话不注入任何写工具（tools 为空），
 *   模型只能返回结构化建议文本；任何状态变更仍由领域命令执行。
 * - 普通模型故障可用带来源的缓存或本地建议。取消、超时及未确认停止或释放必须原样返回。
 * - 缓存带过期；过期后下次请求触发重算。换 Adapter 不改 Web/learner-core（本服务只依赖 AgentAdapter 接口）。
 */

const DEFAULT_TTL_MS = 1000 * 60 * 30; // 30 分钟

interface CacheEntry {
  report: LearningAnalysisReport;
  fingerprint: string;
  expiresAt: number;
}
// 同一进程可打开多个库。只在同一仓储内复用结果，关闭后允许回收。
let analysisCache = new WeakMap<LearnerRepository, Map<string, CacheEntry>>();

export interface RunLearningAnalysisOptions {
  adapter: AgentAdapter;
  repo: LearnerRepository;
  userId: string;
  language?: TargetLanguage | undefined;
  runtimeId?: string | undefined;
  ttlMs?: number | undefined;
  signal?: AbortSignal | undefined;
  forceRefresh?: boolean | undefined;
  model?: string | undefined;
}

/**
 * M7-10 组装不可变学习快照（兼容签名：供分析与本地规则回退共用）。
 * 映射逻辑已迁入 `@lexdistill/learning`；此处只做 port 配接（Repository 调用）、
 * 时间注入与底层异常翻译。任何必需证据读取失败都中止。
 */
export async function buildAnalysisSnapshot(
  repo: LearnerRepository & Partial<Pick<StudyCoachRepository, 'studyBridge'>>,
  userId: string,
  language?: TargetLanguage
): Promise<Result<AnalysisSnapshot, BusinessError>> {
  try {
    const reader = repo.studyBridge?.(userId);
    if (reader) return await reader.analysis(userId, language);
    return await buildAnalysisSnapshotUseCase(
      {
        getProfileSnapshot: () => repo.getProfileSnapshot(userId, language),
        getDueCardsCount: (track) => repo.countDueCards(userId, track),
        getUnresolvedMistakesCount: async (language) => {
          const res = await repo.getMistakes(userId, { resolved: false, language });
          return isOk(res) ? ok(res.value.length) : res;
        },
      },
      { userId, language, assembledAt: new Date().toISOString() }
    );
  } catch (error) {
    return err(
      translateToBusinessError(error, { category: 'DATABASE', action: 'buildAnalysisSnapshot' })
    );
  }
}

const cancelled = () => err(new BusinessError('E_TEXT_CANCELLED', '学情分析请求已取消。', 'AGENT_RUNTIME'));

/** 运行学习分析：缓存 → AI → 回退（缓存/本地规则）。 */
export async function runLearningAnalysis(
  opts: RunLearningAnalysisOptions
): Promise<Result<LearningAnalysisReport, BusinessError>> {
  const { adapter, repo, userId, ttlMs = DEFAULT_TTL_MS, forceRefresh, model } = opts;

  if (opts.signal?.aborted) return cancelled();
  const snapshotRes = await buildAnalysisSnapshot(repo, userId, opts.language);
  if (opts.signal?.aborted) return cancelled();
  if (!isOk(snapshotRes)) return snapshotRes;
  const snapshot = snapshotRes.value;
  const { assembledAt, ...facts } = snapshot;
  const key = JSON.stringify([userId, snapshot.targetLanguage]);
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([adapter.id, opts.runtimeId, model, assembledAt.slice(0, 10), facts]))
    .digest('hex');
  const cache = analysisCache.get(repo) ?? new Map<string, CacheEntry>();
  analysisCache.set(repo, cache);
  const entry = cache.get(key);
  const matching = entry?.fingerprint === fingerprint ? entry : undefined;
  if (!forceRefresh && matching && matching.expiresAt > Date.now()) {
    return ok({ ...matching.report, source: 'cached' });
  }

  const aiRes = await runAiAnalysis(adapter, snapshot, ttlMs, model, opts.signal);
  if (!isOk(aiRes) && ['E_TEXT_STOP_UNCONFIRMED', 'E_TEXT_CLEANUP', 'E_TEXT_TIMEOUT', 'E_TEXT_CANCELLED'].includes(aiRes.error.code)) {
    return aiRes;
  }
  if (opts.signal?.aborted) return cancelled();
  if (isOk(aiRes)) {
    const report = aiRes.value;
    // 迟到的旧请求不得覆盖同一轨道上较新的报告。
    if (cache.get(key) === entry) {
      cache.set(key, { report, fingerprint, expiresAt: Date.parse(report.expiresAt ?? report.generatedAt) });
    }
    return ok(report);
  }

  if (matching) return ok({ ...matching.report, source: 'cached' });
  // 本地规则时间戳由 Gateway 提供（ai-content 不读时钟）。
  return ok(buildLocalRuleReport(snapshot, new Date().toISOString()));
}

async function runAiAnalysis(
  adapter: AgentAdapter,
  snapshot: AnalysisSnapshot,
  ttlMs: number,
  model?: string,
  signal?: AbortSignal
): Promise<Result<LearningAnalysisReport, BusinessError>> {
  // 文本生成 port 的 Gateway 实现：ai-content 传入的 systemPrompt/message/tools
  // 在此原样落到 AgentAdapter（session 创建 → 流式收集 → 关闭全在 port 内）。
  const generateText = async (input: {
    systemPrompt: string;
    message: string;
    tools: [];
  }): Promise<Result<string, BusinessError>> => {
    try {
      return ok(await runIsolatedText({
        select: () => adapter, userId: snapshot.userId, model, signal,
        systemPrompt: input.systemPrompt, message: input.message,
      }));
    } catch (cause) {
      return err(translateToBusinessError(cause, { category: 'AGENT_RUNTIME', action: 'runAiAnalysis' }));
    }
  };
  // 内容用例（解析/报告装配）走 ai-content；时间戳与模型名由 Gateway 提供。
  return generateLearningAnalysisReport(
    { generateText },
    {
      snapshot,
      generatedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      ...(model ? { model } : {}),
    }
  );
}

/** 仅供测试重置缓存。 */
export function __resetAnalysisCacheForTest(): void {
  analysisCache = new WeakMap();
}
