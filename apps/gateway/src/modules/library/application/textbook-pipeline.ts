import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import type { AgentAdapter, AgentPoolDriver } from '@lexdistill/agent-runtime';
import { canonicalizeTocEntries, planTextbookTasks, validateTocPageOrder, TextbookPipelineSettingsSchema, type TextbookPipelineSettings, type TocEntry, type TextbookExtractionTask, type TextbookModelActivity } from '@lexdistill/document-model';
import { BusinessError, ok, err, generateId, translateToBusinessError, logger, type Result } from '@lexdistill/shared';
import type { ImportTask } from '@lexdistill/storage-sqlite';
import type { ContentRepository, FinishTextbookImport } from '../ports.js';
import { type BatchExtractionProgress, type LessonStage } from './lesson-batch-extractor.js';
import { PdfChapterQueue } from './pdf-import/pdf-chapter-queue.js';
import { ChapterReader } from '../tools/chapter-reader.js';
import { PdfTaskWorkspace, agentWorkspaceParent } from './pdf-import/pdf-task-workspace.js';
import type { LessonExtractionJob } from './lesson-batch-extractor.js';
import { ImportMonitor } from './import-monitor.js';
import type { TelemetryTimelineStore } from '../../../infrastructure/telemetry/telemetry-store.js';
import type { TextbookMcpRegistry } from '../mcp/textbook-mcp-server.js';
import type { McpChapterScope } from '../mcp/textbook-mcp-scope.js';
import { type AgentpoolRunInput, bootAgentpoolChapters, runAgentpoolWorkers, closeAgentpoolChapters } from './agentpool-textbook-runner.js';

export interface TextbookPlan {
  toc: readonly (TocEntry & {sortOrder:number})[];
  tasks: TextbookExtractionTask<TocEntry>[];
}

export interface TextbookPipelineInput extends Partial<TextbookPipelineSettings> {
  userId: string; documentId?: string | undefined; title: string;
  language?: string | undefined; filename?: string | undefined;
  tocEntries: readonly TocEntry[];
  preparedPlan?: TextbookPlan;
  lessonJobs?: Array<{ lessonId: string; text: string }> | undefined;
  pdf?: Uint8Array | undefined;
  forceOverwrite?: boolean | undefined;
  model?: string | undefined;
  effort?: string | undefined;
  /** ACP 运行时 id（缺席即 codex-native 默认）。 */
  runtimeId?: string | undefined;
  traceId?: string | undefined; jobId?: string | undefined;
  onProgress?: ((progress: BatchExtractionProgress) => void) | undefined; signal?: AbortSignal | undefined;
  /** 教材 ACP 会话执行所需：MCP 注册表（与 HTTP 挂载共用实例）与网关自寻址。缺省即本轮不执行模型提炼。 */
  mcpRegistry?: TextbookMcpRegistry | undefined;
  openChapterDriver?: AgentpoolRunInput['openChapterDriver'];
  gatewayBaseUrl?: string | undefined;
  /** 测试注入：池驱动、遥测存储与确定性 scope 脚本；生产经路由装配注入。 */
  telemetryStore?: TelemetryTimelineStore | undefined;
  poolDriver?: AgentPoolDriver | undefined;
  onChapterScope?: (scope: McpChapterScope, job: LessonExtractionJob, attempt: number) => void | Promise<void>;
}
export interface TextbookPipelineOutput {
  task: ImportTask; documentId: string; title: string; lessonCount: number;
  allLessonsReady: boolean; successfulLessons: number; failedLessons: number;
  errors: Array<{ lessonId: string; error: string }>;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// The synchronous endpoint may be retried before the caller receives the generated ID.
export function textbookDocumentId(input: TextbookPipelineInput) {
  if (input.documentId) return input.documentId;
  const source = input.pdf ? createHash('sha256').update(input.pdf).digest('hex') : [input.title, input.lessonJobs];
  return 'doc_tb_' + digest([input.userId, input.language ?? 'ja', source]);
}

const activeImports = new WeakMap<ContentRepository, Set<string>>();
function reserveImport(repo: ContentRepository, documentId: string) {
  const active = activeImports.get(repo) ?? new Set<string>();
  activeImports.set(repo, active);
  active.add(documentId);
  return () => active.delete(documentId);
}

// The desktop write crosses a process boundary. Keep the document reserved until the receipt arrives.
export async function abandonIdleChapter(repo: ContentRepository, attempt: Parameters<ContentRepository['abandonChapterRequest']>[0]) {
  if (isImportActive(repo, attempt.documentId)) {
    return err(new BusinessError('E_IMPORT_ACTIVE', '教材任务仍在运行。', 'VALIDATION'));
  }
  const release = reserveImport(repo, attempt.documentId);
  try { return await repo.abandonChapterRequest(attempt); }
  finally { release(); }
}

export function isImportActive(repo: ContentRepository, documentId: string) {
  return activeImports.get(repo)?.has(documentId) ?? false;
}

/** 调度器拥有阶段重试；模型发送、输入生产、校验提交和存储各自分工。 */
export function prepareTextbookPlan(entries: readonly TocEntry[]): Result<TextbookPlan, BusinessError> {
  const valid = validateTocPageOrder(entries);
  if (!valid.ok) return valid;
  const toc = Object.freeze(canonicalizeTocEntries(entries).map(entry => Object.freeze({ ...entry })));
  const planned = planTextbookTasks(toc);
  return planned.ok ? ok({ toc, tasks: planned.value }) : planned;
}

export async function executeTextbookPipeline(repo: ContentRepository, input: TextbookPipelineInput): Promise<Result<TextbookPipelineOutput, BusinessError>> {
  const settings = TextbookPipelineSettingsSchema.safeParse(input);
  if (!settings.success) return err(new BusinessError('E_INVALID_INPUT', '教材提取配置尚未就绪', 'VALIDATION'));
  const config = settings.data;
  const planned = input.preparedPlan ? ok(input.preparedPlan) : prepareTextbookPlan(input.tocEntries);
  if (!planned.ok) return planned;
  const { toc, tasks } = planned.value;
  const documentId = textbookDocumentId(input);
  if (isImportActive(repo, documentId)) return err(new BusinessError('E_IMPORT_ACTIVE', '教材正在提取，请等待本次处理结束。', 'AGENT_RUNTIME'));
  const monitor = new ImportMonitor(input.telemetryStore, input.userId, input.traceId ?? generateId('import'), { documentId, ...(input.jobId ? { jobId: input.jobId } : {}) });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  input.signal?.addEventListener('abort', cancel, { once: true });
  if (input.signal?.aborted) controller.abort();
  let checkpoint: Pick<FinishTextbookImport, 'userId' | 'documentId' | 'taskId' | 'inputVersion'> | undefined;
  const errors: TextbookPipelineOutput['errors'] = [];
  let successful = 0, completed = 0;
  const lessons = tasks.map(task => task.root);
  const byId = new Map(tasks.map(entry => [entry.root.id, entry]));
  const readStats = async () => {
    const result = await repo.getTextbookAssetStats(documentId, input.userId);
    if (!result.ok) throw result.error;
    const { lessonDetails } = result.value;
    if (lessonDetails.length !== lessons.length || lessonDetails.some((row, i) => row.lessonId !== lessons[i]?.id)) {
      throw new BusinessError('E_TEXTBOOK_READ', '已保存的章节清单与本次任务不一致，请重新核对目录。', 'DATABASE');
    }
    return result.value;
  };
  let slices: PdfChapterQueue | undefined;
  const emptyStats = { vocabCount: 0, grammarCount: 0, exerciseCount: 0, hasPassage: false };
  let workspace: PdfTaskWorkspace | undefined;
  // 池关闭失败意味着活动会话可能还在读文件：置位后 finally 保留临时目录。
  let driverCloseFailed = false;
  const emit = (lessonId: string, stage: LessonStage, stats = emptyStats, error?: string, allLessonsReady = false, modelActivity?: TextbookModelActivity, activityOnly = false) => {
    if (!activityOnly) monitor.record('task', stage, { stats, error: error ?? null }, { nodeId: lessonId });
    input.onProgress?.({
    documentId, lessonId, stage, completedCount: completed, successfulCount: successful, totalCount: lessons.length,
    stats, allLessonsReady, ...(error ? { error } : {}), ...(modelActivity ? { modelActivity } : {}),
    });
  };
  const fail = (lessonId: string, error: BusinessError) => { completed++; errors.push({ lessonId, error: error.userMessage }); emit(lessonId, 'failed', emptyStats, error.userMessage); };
  const release = reserveImport(repo, documentId);
  try {
    monitor.record('task', 'started', { title: input.title, directory: toc, settings: config, model: input.model ?? null, effort: input.effort ?? null });
    if (controller.signal.aborted) throw new BusinessError('E_CANCELLED', '教材提取已取消', 'TOOL_EXECUTION');
    const sourceFingerprint = input.pdf ? createHash('sha256').update(input.pdf).digest('hex') : undefined;
    const inputVersion = digest([sourceFingerprint ?? input.lessonJobs, toc, input.language ?? 'ja',
      input.runtimeId ?? 'codex-native', input.model, input.effort, !!input.forceOverwrite, config]);
    const opened = await repo.openTextbookImport({
      documentId, userId: input.userId, title: input.title, language: input.language ?? 'ja', entries: toc,
      filename: input.filename ?? `${input.title}.pdf`, sourceFingerprint, inputVersion, chapterIds: lessons.map(lesson => lesson.id),
    });
    if (!opened.ok) return opened;
    const { task } = opened.value;
    checkpoint = { userId: input.userId, documentId, taskId: task.id, inputVersion };
    monitor.record('directory', 'saved_outline', opened.value.outline);
    const existing = await readStats();
    const details = new Map(existing.lessonDetails.map(item => [item.lessonId, item]));
    const committed = new Set(opened.value.committed);
    const ready = new Set(existing.lessonDetails.filter(item =>
      item.status === 'ready' && (!input.forceOverwrite || committed.has(item.lessonId))).map(item => item.lessonId));
    if (opened.value.committed.some(id => !ready.has(id))) {
      throw new BusinessError('E_CHAPTER_RECEIPT', '章节提交记录与学习内容不一致，已停止提取。', 'DATABASE');
    }
    const pending = lessons.filter(lesson => !ready.has(lesson.id));
    for (const lesson of lessons.filter(item => ready.has(item.id))) {
      const stats = details.get(lesson.id)!;
      successful++; completed++; emit(lesson.id, 'saved', { vocabCount: stats.vocabCount, grammarCount: stats.grammarCount, exerciseCount: stats.exerciseCount, hasPassage: stats.hasPassage });
    }
    if (pending.length) {
      const prepared: LessonExtractionJob[] = [];
      // 池子和装载/切分同时起：拉进程的几秒不再干等。Agent cwd 必须先存在。
      const poolCwd = input.pdf ? agentWorkspaceParent() : process.cwd();
      if (input.pdf) await mkdir(poolCwd, { recursive: true });
      const poolSize = Math.max(1, Math.min(config.poolSize, pending.length));
      const boot = input.mcpRegistry && input.gatewayBaseUrl
        ? bootAgentpoolChapters({
          registry: input.mcpRegistry,
          openChapterDriver:input.openChapterDriver,
          gatewayBaseUrl: input.gatewayBaseUrl,
          userId: input.userId,
          documentId,
          workingDirectory: poolCwd,
          ...(input.runtimeId ? { runtimeId: input.runtimeId } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.effort ? { effort: input.effort } : {}),
          ...(input.poolDriver ? { driver: input.poolDriver } : {}),
        }, poolSize)
        : null;
      // Attach a rejection handler before asynchronous PDF preparation. The original promise is awaited below.
      void boot?.catch(() => undefined);
      // 装载/切分中途失败或取消：已起来的池子必须收走，不留孤儿进程。
      const settleBoot = async (): Promise<void> => {
        if (!boot || !input.mcpRegistry) return;
        const started = await boot.catch(() => null);
        if (started) ({ driverCloseFailed } = await closeAgentpoolChapters({ registry: input.mcpRegistry, monitor }, started));
      };
      try {
        if (input.pdf) {
          const created = await PdfTaskWorkspace.create(input.pdf, controller.signal);
          if (!created.ok) throw created.error;
          workspace = created.value;
          slices = new PdfChapterQueue(workspace, config.queueCapacity, controller.signal);
        }
        const supplied = new Map(input.lessonJobs?.map(job => [job.lessonId, job]) ?? []);
        if (input.lessonJobs && (supplied.size !== input.lessonJobs.length || input.lessonJobs.some(job => !byId.has(job.lessonId)))) throw new BusinessError('E_TOC_SLOT_NOT_FOUND', '章节输入含重复或未知目录 ID', 'VALIDATION');
        // Only plan ranges here. The bounded queue starts slicing on first demand.
        for (const [index, lesson] of pending.entries()) {
          if (controller.signal.aborted) throw new BusinessError('E_CANCELLED', '教材处理已取消', 'TOOL_EXECUTION');
          const task = byId.get(lesson.id)!;
          const base = { documentId, lessonId: lesson.id, title: lesson.title, language: input.language ?? 'ja', allowAiExercises: config.allowAiExercises, tocEntries: task.entries, tocPath: task.ancestors, text: '' };
          if (workspace && slices) {
            const end = lesson.endPage ?? workspace.pageCount;
            if (!Number.isSafeInteger(end) || end < lesson.startPage || end > workspace.pageCount || lesson.startPage < 1 || lesson.startPage > workspace.pageCount) {
              fail(lesson.id, new BusinessError('E_PDF_PAGE_RANGE_INVALID', '章节页码超出教材范围，请核对目录', 'VALIDATION')); continue;
            }
            slices.add(lesson.id, { name: `${index + 1}.pdf`, first: lesson.startPage, last: end });
            prepared.push({ ...base, reader: new ChapterReader(workspace, toc, lesson.startPage, end) });
          } else {
            const text = supplied.get(lesson.id)?.text.trim();
            if (!text) { fail(lesson.id, new BusinessError('E_CHAPTER_TEXT_EMPTY', '该章没有可用文字或 PDF', 'VALIDATION')); continue; }
            prepared.push({ ...base, text });
            monitor.record('text', 'ready', { text }, { nodeId: lesson.id });
          }
        }
      } catch (cause) {
        await settleBoot();
        throw cause;
      }
      // 教材 ACP 会话执行：MCP 注册表与网关自寻址由调用方注入；缺省则本批章节显式失败。
      // 池子在上面已经提前起好，这里只等它就绪（装载切分的时间盖住了拉进程）。
      if (!boot || !input.mcpRegistry || !input.gatewayBaseUrl) {
        for (const job of prepared) {
          emit(job.lessonId, 'queued');
          fail(job.lessonId, new BusinessError('E_TEXTBOOK_DRIVER_MISSING', '教材执行器未接线，无法提炼本章', 'AGENT_RUNTIME', false));
        }
      } else {
        const started = await boot;
        try {
          // 扫描版烘图推迟到章节开工（执行循环内），与模型轮次重叠。
          const activeWorkspace = workspace;
          const queue = slices;
          if (prepared.length) await runAgentpoolWorkers({
            registry: input.mcpRegistry,
            gatewayBaseUrl: input.gatewayBaseUrl,
            userId: input.userId,
            documentId,
            importTaskId: task.id,
            jobs: prepared,
            poolSize: config.poolSize,
            ...(input.model ? { model: input.model } : {}),
            ...(input.effort ? { effort: input.effort } : {}),
            ...(input.onChapterScope ? { onChapterScope: input.onChapterScope } : {}),
            workingDirectory: workspace?.workingDirectory ?? process.cwd(),
            allowAiExercises: config.allowAiExercises,
            ...(input.forceOverwrite ? { forceOverwrite: true } : {}),
            ...(activeWorkspace && queue ? {
              prepareChapter: async (job: LessonExtractionJob) => {
                const ready = await queue.prepare(job);
                if (ready.ok) monitor.record('text', 'chapter_pdf', ready.value.pdfFile, { nodeId: job.lessonId });
                return ready;
              },
              releaseChapter: async (job: LessonExtractionJob) => {
                if (job.pdfFile) await activeWorkspace.releaseChapter(job.pdfFile);
              },
            } : {}),
            firstResponseTimeoutMs: config.firstResponseTimeoutMs,
            stallTimeoutMs: config.stallTimeoutMs,
            wallTimeoutMs: config.wallTimeoutMs,
            toolRepairRetries: config.toolRepairRetries,
            modelRetries: config.modelRetries,
            storageRetries: config.storageRetries,
            signal: controller.signal,
            monitor,
            emit,
            fail,
            markSaved: (lessonId, stats, receipt) => {
              successful++;
              completed++;
              emit(lessonId, 'saved', stats, undefined, receipt.allLessonsReady);
            },
          }, started);
        } finally {
          ({ driverCloseFailed } = await closeAgentpoolChapters({ registry: input.mcpRegistry, monitor }, started));
        }
      }
    }
    if (driverCloseFailed) throw new BusinessError('E_AGENTPOOL_CLOSE', '会话池未确认关闭，已保存章节保留。', 'AGENT_RUNTIME');
    if (controller.signal.aborted) throw new BusinessError('E_CANCELLED', '教材提取已取消，已保存章节保留', 'TOOL_EXECUTION');
    const stats = await readStats();
    const allLessonsReady = errors.length === 0 && stats.lessons > 0 && stats.readyLessons === stats.lessons;
    const updated = await repo.finishTextbookImport({ ...checkpoint, status: allLessonsReady ? 'done' : 'failed', lessons: successful, ...(errors.length ? { error: errors.map(item => `${item.lessonId}: ${item.error}`).join('; ') } : {}) });
    // Keep the processing task recoverable if its final checkpoint failed after a chapter commit.
    if (!updated.ok) {
      monitor.record('task', 'error', { code: updated.error.code, message: updated.error.userMessage });
      return updated;
    }
    return ok({ task: updated.value, documentId, title: input.title, lessonCount: lessons.length, allLessonsReady, successfulLessons: successful, failedLessons: errors.length, errors });
  } catch (cause) {
    const error = cause instanceof BusinessError ? cause : translateToBusinessError(cause, { category: 'TOOL_EXECUTION', fallbackMessage: '教材处理失败，已保存章节保留' });
    // Keep the original input version and retry budget for reconciliation.
    if (checkpoint && error.code !== 'E_LESSON_UNCONFIRMED' && error.code !== 'E_TEXTBOOK_READ') {
      const closed = await repo.finishTextbookImport({ ...checkpoint, status: 'failed', error: error.userMessage });
      if (!closed.ok) {
        monitor.record('task', 'error', { code: closed.error.code, message: closed.error.userMessage });
        return closed;
      }
    }
    monitor.record('task', 'error', { code: error.code, message: error.userMessage });
    return err(error);
  } finally {
    controller.abort();
    await slices?.close();
    release();
    if (driverCloseFailed) {
      logger.error('会话池关闭未完成，保留本次临时 PDF 目录待查');
      monitor.record('task', 'error', { code: 'E_AGENTPOOL_CLOSE', message: '会话池关闭未完成，临时文件已保留待查' });
    } else {
      await workspace?.close().catch(cause => logger.warn('章节临时 PDF 清理失败', { cause: String(cause) }));
    }
    monitor.record('task', 'ended', { successful, errors, cancelled: input.signal?.aborted ?? false });
    await monitor.flush();
    input.signal?.removeEventListener('abort', cancel);
  }
}
