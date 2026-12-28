import type { DesktopStudy } from '../../infrastructure/desktop-study-plan.js';
import { BusinessError, generateId } from '@lexdistill/shared';
import {
  CreateGenerationTaskSchema,
  GenerationRunLimitsSchema,
  type CreateGenerationTask,
  type GenerationBinding,
  type GenerationTaskSnapshot,
  type GenerationTaskSummary,
} from '@lexdistill/protocol';
import { assertBlueprintFitsConfig } from './blueprint.js';
import type { GenerationAudioRenderer, QuestionGenerationRepository } from './ports.js';
import { toStudentPaper, toReviewPaper } from './student-view.js';

export interface GenerationServiceDeps {
  repository: QuestionGenerationRepository;
  native?: (userId: string) => DesktopStudy['generationTasks'] | undefined;
  audio?: GenerationAudioRenderer | undefined;
}

/**
 * P1 宿主任务入口：创建、查询、取消与资产读取。
 * 权限来自可信用户上下文（桌面本地调用方传入的 userId），不接受模型填写的身份。
 * 同一任务同时只允许一个运行所有者（内存守卫 + DB ACTIVE 状态双重检查）。
 */
export class GenerationTaskService {
  private readonly owners = new Map<
    string,
    { abort: AbortController; done: Promise<BusinessError | undefined>; release: (error?: BusinessError) => void }
  >();
  private readonly closing = new Set<string>();
  private stopping = false;

  // A timed-out caller may retry. Only the actual runner can release the owner.
  private async waitForClose(pending: Promise<BusinessError | undefined>[], timeoutMs: number) {
    if (!pending.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const results = await Promise.race([
        Promise.all(pending),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new BusinessError(
                  'E_GENERATION_BUSY',
                  '出题会话仍在关闭，请稍后核对任务状态。',
                  'TOOL_EXECUTION',
                  true
                )
              ),
            timeoutMs
          );
        }),
      ]);
      const failed = results.find(error => error !== undefined);
      if (failed) throw failed;
    } finally {
      clearTimeout(timer);
    }
  }

  async shutdown() {
    this.stopping = true;
    const owners = [...this.owners.values()];
    for (const owner of owners) owner.abort.abort();
    // Leave time for the ACP pool to close inside Tauri's 30 second shutdown budget.
    await this.waitForClose(
      owners.map((owner) => owner.done),
      20_000
    );
  }

  get isStopping() {
    return this.stopping;
  }

  constructor(private readonly deps: GenerationServiceDeps) {}

  native(userId: string) {
    return this.deps.native?.(userId);
  }

  private prepare(input: CreateGenerationTask) {
    const parsed = CreateGenerationTaskSchema.parse(input);
    if (!parsed.userId.trim() || !parsed.sessionId.trim() || !parsed.turnId.trim()) {
      throw new BusinessError('E_GENERATION_CONFIG', '任务身份不正确', 'VALIDATION');
    }
    if (parsed.blueprint) assertBlueprintFitsConfig(parsed.config, parsed.blueprint);
    // 运行预算一律归一化存储（含默认），避免 runner 幂等复用时 NULL 与默认值冲突。
    const runLimits = GenerationRunLimitsSchema.parse(parsed.runLimits ?? {});
    const binding: GenerationBinding = {
      taskId: parsed.taskId?.trim() || generateId('gen'),
      userId: parsed.userId,
      sessionId: parsed.sessionId,
      turnId: parsed.turnId,
    };
    const expiresAt = parsed.expiresAt ?? new Date(Date.now() + 30 * 60 * 1000).toISOString();
    return { binding, parsed, expiresAt, runLimits };
  }

  async requestTask(input: CreateGenerationTask) {
    const native = this.native(input.userId);
    if (!native) return this.createTask(input);
    const { binding, parsed, expiresAt, runLimits } = this.prepare(input);
    return native.create(binding, parsed, expiresAt, runLimits);
  }

  createTask(input: CreateGenerationTask): GenerationBinding {
    const { binding, parsed, expiresAt, runLimits } = this.prepare(input);
    this.deps.repository.createTask(binding, parsed.config, expiresAt, {
      ...(parsed.blueprint ? { blueprint: parsed.blueprint } : {}),
      runLimits,
      ...(parsed.objective ? { objective: parsed.objective } : {}),
    });
    return binding;
  }

  queryTask(userId: string, taskId: string): GenerationTaskSnapshot {
    if (!userId.trim() || !taskId.trim())
      throw new BusinessError('E_GENERATION_SCOPE', '任务归属不正确', 'SECURITY');
    return this.deps.repository.describeTask(userId, taskId);
  }

  listUserTasks(userId: string, language?: GenerationTaskSummary['language']): GenerationTaskSummary[] {
    if (!userId.trim()) throw new BusinessError('E_GENERATION_SCOPE', '任务归属不正确', 'SECURITY');
    return this.deps.repository.listUserTasks(userId, language);
  }

  async snapshot(
    userId: string,
    taskId: string,
    action: 'snapshot' | 'start' = 'snapshot'
  ): Promise<GenerationTaskSnapshot> {
    const native = this.native(userId);
    return native ? native.task(taskId, action) : this.queryTask(userId, taskId);
  }

  // Wait for resource owners, including session.close after the DB reaches its terminal state.
  async cancelTask(userId: string, taskId: string): Promise<GenerationTaskSnapshot> {
    const native = this.native(userId);
    const snapshot = await this.snapshot(userId, taskId);
    const owner = this.owners.get(taskId);
    if (owner) {
      if (snapshot.status === 'ACTIVE') owner.abort.abort();
      await this.waitForClose([owner.done], 5_000);
    }
    if (snapshot.status !== 'ACTIVE') return snapshot;
    if (this.closing.has(taskId))
      throw new BusinessError('E_GENERATION_BUSY', '该任务正在收尾，请稍后核对。', 'TOOL_EXECUTION', true);
    this.closing.add(taskId);
    try {
      if (native) return await native.task(taskId, 'cancel');
      this.deps.repository.recoverOrphanedTasks(userId, [taskId]);
      return this.queryTask(userId, taskId);
    } finally {
      this.closing.delete(taskId);
    }
  }

  async recover(userId: string, taskIds: string[]) {
    const native = this.native(userId);
    if (!native) return this.recoverOrphanedTasks(userId, taskIds);
    const ids = [...new Set(taskIds)].filter((id) => !this.hasOwner(id));
    if (!ids.length) return [];
    ids.forEach((id) => this.closing.add(id));
    try {
      return await native.recover(ids);
    } finally {
      ids.forEach((id) => this.closing.delete(id));
    }
  }

  readPaper(userId: string, taskId: string, paperId: string) {
    return this.deps.repository.readTaskPaper(userId, taskId, paperId);
  }

  readStudentPaper(userId: string, taskId: string, paperId: string, input?: { releaseTranscript?: boolean }) {
    return toStudentPaper(this.readPaper(userId, taskId, paperId), input);
  }

  /** P3 重开恢复：试卷下用户自己的作答保留（归属已校验，不含参考答案）。 */
  listBankSubmissions(userId: string, taskId: string, paperId: string) {
    if (!userId.trim() || !taskId.trim() || !paperId.trim())
      throw new BusinessError('E_GENERATION_SCOPE', '任务归属不正确', 'SECURITY');
    // 学生读口：批改回执（分数/反馈/修订建议）仅在合法判分后释放；
    // 待批改与失败态保留行但清空回执，后端仍私自保留原文供重试。
    return this.deps.repository
      .listBankSubmissions(userId, taskId, paperId)
      .map((row) => (row.status === 'GRADED' ? row : { ...row, grading: null }));
  }

  /**
   * P2 复盘视图：已作答题目释放完整快照，未作答保持隐藏。
   * 释放资格由同一 quiz_attempts 事实表在后端判定，客户端无权指定。
   */
  readReviewPaper(userId: string, taskId: string, paperId: string) {
    const paper = this.readPaper(userId, taskId, paperId);
    const states = this.deps.repository.bankAnswerStates(
      userId,
      paper.items.map((item) => item.id)
    );
    return toReviewPaper(
      paper,
      new Set(states.filter((state) => state.hasGraded).map((state) => state.questionId))
    );
  }

  readAudio(userId: string, taskId: string, materialId: string): { bytes: Uint8Array; mimeType: string } {
    const repo = this.deps.repository as QuestionGenerationRepository & {
      readAudio(userId: string, taskId: string, materialId: string): { bytes: Uint8Array; mimeType: string };
    };
    if (typeof repo.readAudio !== 'function')
      throw new BusinessError('E_NOT_FOUND', '音频不存在', 'SECURITY');
    const result = repo.readAudio(userId, taskId, materialId);
    if (!result.bytes.byteLength || result.bytes.byteLength > 25 * 1024 * 1024) {
      throw new BusinessError('E_AUDIO_INVALID', '音频大小异常', 'VALIDATION');
    }
    return result;
  }

  recoverOrphanedTasks(userId: string, taskIds: string[]): string[] {
    const active = taskIds.filter((id) => !this.hasOwner(id));
    if (active.length === 0) return [];
    return this.deps.repository.recoverOrphanedTasks(userId, active);
  }

  defaultRunLimits(): { maxModelRounds: number; maxRepairAttempts: number; maxDurationMs: number } {
    return GenerationRunLimitsSchema.parse({});
  }

  /** @internal 运行器占用/释放 single-owner 守卫。 */
  tryAcquireOwner(taskId: string, abort: AbortController): boolean {
    if (this.stopping || this.hasOwner(taskId)) return false;
    const { promise, resolve } = Promise.withResolvers<BusinessError | undefined>();
    this.owners.set(taskId, { abort, done: promise, release: resolve });
    return true;
  }

  /** @internal */
  releaseOwner(taskId: string, cleanupError?: BusinessError): void {
    this.owners.get(taskId)?.release(cleanupError);
    this.owners.delete(taskId);
  }

  /** @internal */
  hasOwner(taskId: string): boolean {
    return this.owners.has(taskId) || this.closing.has(taskId);
  }
}
