import {
  BusinessError,
  err,
  generateId,
  isOk,
  logger,
  ok,
  type Result,
  translateToBusinessError,
} from '@lexdistill/shared';
import type { TextbookPipelineJobSnapshot } from '@lexdistill/protocol';
import type { ContentRepository } from '../ports.js';
import type { DesktopStudy } from '../../../infrastructure/desktop-study-plan.js';
import { desktopOwner } from '../../../infrastructure/desktop-owner.js';
import {
  executeTextbookPipeline,
  textbookDocumentId,
  prepareTextbookPlan,
  type TextbookPipelineInput,
} from './textbook-pipeline.js';

export type StartPipelineJobInput = TextbookPipelineInput;

interface RunningPipelineJob {
  snapshot: TextbookPipelineJobSnapshot;
  controller: AbortController;
  lessonIds: string[];
  promise: Promise<void>;
  listeners: Set<(snapshot: TextbookPipelineJobSnapshot) => void>;
}

/**
 * AI-Native 教材整书流水线提炼任务注册表（进程内单例与事件流管理）。
 *
 * 核心架构特性：
 * 1. 任务与 HTTP 请求完全解耦：启动时秒级返回 202 + jobId，后台并发执行；
 * 2. 同教材单例防重：防止用户重复多次点击导致重复建任务抢占算力；
 * 3. 广播发布/订阅池 (Pub/Sub)：支持向多个 SSE 客户端并发推送事件（断线重连/多标签同步）；
 * 4. 可中断取消机制：通过 AbortController 安全收尾。
 */
export class TextbookPipelineJobRegistry {
  private readonly jobs = new Map<string, RunningPipelineJob>();
  private stopping = false;

  public native?: DesktopStudy['importJobs'];

  public async prepare(input: StartPipelineJobInput) {
    if (!this.native || input.userId !== desktopOwner) return input;
    const documentId = textbookDocumentId(input);
    const preparedPlan = await this.native.plan(documentId, input.language ?? 'ja', input.tocEntries);
    return { ...input, documentId, preparedPlan };
  }

  public async authorize(
    userId: string,
    jobId: string,
    intent: 'read' | 'watch' | 'cancel',
    snapshot = this.get(jobId)
  ) {
    const job = this.jobs.get(jobId);
    if (
      !job ||
      !snapshot ||
      job.snapshot.userId !== userId ||
      snapshot.userId !== userId ||
      snapshot.jobId !== jobId ||
      snapshot.documentId !== job.snapshot.documentId
    ) {
      throw new BusinessError('E_NOT_FOUND', '未找到指定的提炼任务', 'LEARNER_STATE');
    }
    const abort =
      this.native && userId === desktopOwner
        ? await this.native.access(snapshot, job.lessonIds, intent)
        : intent === 'cancel' && snapshot.status === 'running';
    return { snapshot, abort };
  }

  public start(
    repo: ContentRepository,
    input: StartPipelineJobInput
  ): Result<TextbookPipelineJobSnapshot, BusinessError> {
    if (this.stopping) {
      return err(
        new BusinessError('E_PIPELINE_CLOSING', '正在关闭导入服务，请重新打开应用后继续。', 'TOOL_EXECUTION')
      );
    }
    // 0. 防重复提交：若同文档已有正在运行的任务，直接返回该任务快照
    const documentId = textbookDocumentId(input);
    for (const job of this.jobs.values()) {
      if (
        job.snapshot.documentId === documentId &&
        job.snapshot.userId === input.userId &&
        job.snapshot.status === 'running'
      ) {
        return ok({ ...job.snapshot, failedLessons: [...job.snapshot.failedLessons] });
      }
    }

    const jobId = generateId('pipejob');
    const traceId = input.traceId ?? generateId('import');
    const now = new Date().toISOString();
    const planned = input.preparedPlan ? ok(input.preparedPlan) : prepareTextbookPlan(input.tocEntries);
    if (!planned.ok) return planned;
    const lessonIds = planned.value.tasks.map((task) => task.root.id);
    const totalLessons = lessonIds.length;

    const snapshot: TextbookPipelineJobSnapshot = {
      jobId,
      traceId,
      userId: input.userId,
      documentId,
      title: input.title,
      status: 'running',
      totalLessons,
      doneLessons: 0,
      successfulLessons: 0,
      failedLessons: [],
      lessonStages: {},
      ...(input.poolSize ? { concurrency: input.poolSize } : {}),
      ...(input.model ? { model: input.model } : {}),
      startedAt: now,
    };

    const controller = new AbortController();
    const listeners = new Set<(s: TextbookPipelineJobSnapshot) => void>();

    const running: RunningPipelineJob = {
      snapshot,
      controller,
      listeners,
      lessonIds,
      promise: this.runPipeline(repo, snapshot, controller.signal, {
        ...input,
        preparedPlan: planned.value,
        documentId,
        traceId,
        jobId,
      }),
    };

    this.jobs.set(jobId, running);
    void running.promise.catch(() => {});

    return ok({ ...snapshot, failedLessons: [] });
  }

  public get(jobId: string): TextbookPipelineJobSnapshot | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    return { ...job.snapshot, failedLessons: [...job.snapshot.failedLessons] };
  }

  public getActive(userId: string): TextbookPipelineJobSnapshot | null {
    for (const job of this.jobs.values()) {
      if (job.snapshot.userId === userId && job.snapshot.status === 'running') {
        return { ...job.snapshot, failedLessons: [...job.snapshot.failedLessons] };
      }
    }
    return null;
  }

  public async cancel(jobId: string): Promise<Result<TextbookPipelineJobSnapshot, BusinessError>> {
    const job = this.jobs.get(jobId);
    if (!job) {
      return err(new BusinessError('E_NOT_FOUND', '未找到指定的提炼任务', 'LEARNER_STATE'));
    }
    if (job.snapshot.status !== 'running') {
      return ok({ ...job.snapshot, failedLessons: [...job.snapshot.failedLessons] });
    }
    // Keep the document reserved until all leases and the final checkpoint settle.
    job.controller.abort();
    await job.promise;
    return ok({ ...job.snapshot, failedLessons: [...job.snapshot.failedLessons] });
  }

  /** 网关退出先取消任务并等待原生批次/会话释放；检查点是已提交章节。 */
  public async shutdown(): Promise<void> {
    this.stopping = true;
    const jobs = [...this.jobs.values()];
    for (const job of jobs) if (job.snapshot.status === 'running') job.controller.abort();
    await Promise.allSettled(jobs.map((job) => job.promise));
  }

  public subscribe(jobId: string, listener: (snapshot: TextbookPipelineJobSnapshot) => void): () => void {
    const job = this.jobs.get(jobId);
    if (!job) {
      return () => {};
    }
    job.listeners.add(listener);
    // 订阅挂载时立即投递当前内存快照
    listener({ ...job.snapshot, failedLessons: [...job.snapshot.failedLessons] });
    return () => {
      job.listeners.delete(listener);
    };
  }

  private broadcast(jobId: string): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    const copy = { ...job.snapshot, failedLessons: [...job.snapshot.failedLessons] };
    for (const listener of job.listeners) {
      try {
        listener(copy);
      } catch (err) {
        logger.debug('[TextbookPipelineJobRegistry] SSE listener dispatch error:', err);
      }
    }
  }

  private async runPipeline(
    repo: ContentRepository,
    snapshot: TextbookPipelineJobSnapshot,
    signal: AbortSignal,
    input: TextbookPipelineInput
  ): Promise<void> {
    logger.info('[TextbookPipelineJobRegistry] 开始后台并发执行流水线任务', {
      jobId: snapshot.jobId,
      documentId: snapshot.documentId,
      title: snapshot.title,
    });

    try {
      const pipelineRes = await executeTextbookPipeline(repo, {
        ...input,
        signal,
        onProgress: (prog) => {
          if (signal.aborted) return;
          snapshot.doneLessons = prog.completedCount;
          snapshot.currentLessonId = prog.lessonId;
          snapshot.currentStage = prog.stage;
          snapshot.lessonStages = { ...snapshot.lessonStages, [prog.lessonId]: prog.stage };
          if (prog.modelActivity)
            snapshot.lessonActivities = { ...snapshot.lessonActivities, [prog.lessonId]: prog.modelActivity };
          const currentEntry = input.tocEntries.find((e) => e.id === prog.lessonId);
          snapshot.currentLessonTitle = currentEntry?.title ?? prog.lessonId;
          snapshot.successfulLessons = prog.successfulCount ?? snapshot.successfulLessons;
          if (prog.error) {
            snapshot.failedLessons.push({
              lessonId: prog.lessonId,
              title: currentEntry?.title ?? prog.lessonId,
              error: prog.error,
            });
          }
          this.broadcast(snapshot.jobId);
        },
      });

      if (!pipelineRes.ok && pipelineRes.error.code === 'E_CANCELLED' && signal.aborted) {
        snapshot.status = 'cancelled';
        snapshot.finishedAt = new Date().toISOString();
        this.broadcast(snapshot.jobId);
        return;
      }

      if (isOk(pipelineRes)) {
        snapshot.status = pipelineRes.value.allLessonsReady ? 'done' : 'failed';
        snapshot.doneLessons = pipelineRes.value.lessonCount;
        snapshot.successfulLessons = pipelineRes.value.successfulLessons;
        snapshot.failedLessons = pipelineRes.value.errors.map((e) => ({
          lessonId: e.lessonId,
          title: input.tocEntries.find((te) => te.id === e.lessonId)?.title ?? e.lessonId,
          error: e.error,
        }));
        snapshot.finishedAt = new Date().toISOString();
        logger.info('[TextbookPipelineJobRegistry] 任务完成', {
          jobId: snapshot.jobId,
          successfulLessons: snapshot.successfulLessons,
          status: snapshot.status,
        });
      } else {
        snapshot.status = 'failed';
        snapshot.error = pipelineRes.error.userMessage;
        snapshot.finishedAt = new Date().toISOString();
        logger.warn('[TextbookPipelineJobRegistry] 流水线执行失败', {
          jobId: snapshot.jobId,
          error: pipelineRes.error.userMessage,
        });
      }
      this.broadcast(snapshot.jobId);
    } catch (cause) {
      snapshot.status = 'failed';
      snapshot.error = translateToBusinessError(cause, {
        category: 'AGENT_RUNTIME',
        fallbackMessage: '教材提炼中断，请查看已保存内容后重试',
      }).userMessage;
      snapshot.finishedAt = new Date().toISOString();
      this.broadcast(snapshot.jobId);
    }
  }
}
