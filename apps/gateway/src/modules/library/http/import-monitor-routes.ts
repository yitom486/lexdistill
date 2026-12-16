import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { isImportActive } from '../application/textbook-pipeline.js';
import { AbandonChapterSchema, TextbookASTSchema, planTextbookTasks, SavedTextbookContentSchema } from '@lexdistill/document-model';
import { BusinessError } from '@lexdistill/shared';
import type { ContentRepository } from '../ports.js';
import type { TelemetryTimelineStore } from '../../../infrastructure/telemetry/telemetry-store.js';
import { getImportMonitorWarning, IMPORT_MONITOR_REFRESH_MS } from '../application/import-monitor.js';
import { formatBusinessErrorResponse } from '../../../errors/http-error-handler.js';

const cursorSchema = z.coerce.number().int().nonnegative();
export function createImportMonitorRoutes(repo: ContentRepository, telemetryStore: TelemetryTimelineStore) {
  return new Hono()
    .get('/api/documents/:userId/textbook-pending/:documentId', async c => {
      const { userId, documentId } = c.req.param();
      const result = await repo.pendingChapterRequests(userId, documentId);
      if (!result.ok) return formatBusinessErrorResponse(c, result.error);
      return c.json({ requests: result.value, active: isImportActive(repo, documentId) });
    })
    .post('/api/documents/:userId/textbook-pending/:documentId/abandon', async c => {
      const { userId, documentId } = c.req.param();
      const parsed = AbandonChapterSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_INPUT', '请确认再次提取可能产生重复费用。', 'VALIDATION'));
      if (isImportActive(repo, documentId)) return formatBusinessErrorResponse(c, new BusinessError('E_IMPORT_ACTIVE', '教材任务仍在运行。', 'VALIDATION'));
      const { chapterId, taskId, attemptId } = parsed.data;
      const result = await repo.abandonChapterRequest({ userId, documentId, chapterId, taskId, attemptId });
      if (!result.ok) return formatBusinessErrorResponse(c, result.error);
      return c.json({ abandoned: true });
    })
    .get('/api/documents/:userId/textbook-imports/:traceId', async c => {
      const parsed = cursorSchema.safeParse(c.req.query('after') ?? 0);
      if (!parsed.success) return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_INPUT', '交互记录游标无效', 'VALIDATION'));
      const userId = c.req.param('userId'), traceId = c.req.param('traceId');
      const result = await telemetryStore.listTimelineEvents({ userId, traceId, after: parsed.data, limit: 200 });
      if (!result.ok) return formatBusinessErrorResponse(c, result.error);
      const warning = getImportMonitorWarning(userId, traceId);
      return c.json({ events: result.value, cursor: result.value.at(-1)?.sequence ?? parsed.data, ...(warning ? { warning } : {}) });
    })
    .get('/api/documents/:userId/textbook-imports/:traceId/details/:sequence', async c => {
      const parsed = cursorSchema.safeParse(c.req.param('sequence'));
      if (!parsed.success) return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_INPUT', '交互记录编号无效', 'VALIDATION'));
      const result = await telemetryStore.getTimelineEvent(c.req.param('userId'), c.req.param('traceId'), parsed.data);
      if (!result.ok) return formatBusinessErrorResponse(c, result.error);
      return result.value ? c.json(result.value) : formatBusinessErrorResponse(c, new BusinessError('E_NOT_FOUND', '未找到本次交互记录', 'LEARNER_STATE'));
    })
    .get('/api/documents/:userId/textbook-imports/:traceId/events', c => {
      const parsed = cursorSchema.safeParse(c.req.header('Last-Event-ID') ?? c.req.query('after') ?? 0);
      if (!parsed.success) return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_INPUT', '交互记录游标无效', 'VALIDATION'));
      const userId = c.req.param('userId'), traceId = c.req.param('traceId');
      return streamSSE(c, async stream => {
        let cursor = parsed.data;
        while (!stream.aborted) {
          const result = await telemetryStore.listTimelineEvents({ userId, traceId, after: cursor, limit: 200 });
          const warning = getImportMonitorWarning(userId, traceId);
          if (!result.ok || warning) await stream.writeSSE({ event: 'monitor.warning', data: JSON.stringify({ warning: warning ?? '监视记录读取失败，请重开弹窗后核对' }) });
          if (result.ok) for (const event of result.value) {
            await stream.writeSSE({ event: 'monitor.event', id: String(event.sequence), data: JSON.stringify(event) });
            cursor = event.sequence;
          }
          await stream.sleep(IMPORT_MONITOR_REFRESH_MS);
        }
      });
    })
    .get('/api/documents/:userId/textbook-saved/:documentId/:nodeId', async c => {
      const document = await repo.getDocumentById(c.req.param('documentId'));
      if (!document.ok) return formatBusinessErrorResponse(c, document.error);
      if (!document.value || document.value.userId !== c.req.param('userId')) return formatBusinessErrorResponse(c, new BusinessError('E_NOT_FOUND', '未找到当前用户的教材', 'LEARNER_STATE'));
      let stored: unknown = null;
      try { stored = JSON.parse(document.value.astJson ?? 'null'); } catch { /* 下方统一返回业务错误。 */ }
      const ast = TextbookASTSchema.safeParse(stored);
      if (!ast.success) return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_TEXTBOOK_AST', '教材保存底稿无法读取', 'VALIDATION'));
      const node = ast.data.lessons.find(item => item.id === c.req.param('nodeId'));
      if (!node) return formatBusinessErrorResponse(c, new BusinessError('E_NOT_FOUND', '未找到保存的目录节点', 'LEARNER_STATE'));
      const planned = planTextbookTasks(ast.data.lessons.map(item => ({ ...item, level: item.kind ?? 'lesson' })));
      if (!planned.ok) return formatBusinessErrorResponse(c, planned.error);
      const task = planned.value.find(task => task.entries.some(entry => entry.id === node.id));
      const entries = task ? [...task.ancestors, ...task.entries] : [];
      const stats = await repo.getTextbookAssetStats(document.value.id);
      if (!stats.ok) return formatBusinessErrorResponse(c, stats.error);
      const counts = stats.value.lessonDetails.find(item => item.lessonId === node.id);
      return c.json(SavedTextbookContentSchema.parse({ documentId: document.value.id, nodeId: node.id, title: node.title, readAt: new Date().toISOString(), status: node.status, content: node.content ?? null, ...(node.learningContent ? { learningContent: node.learningContent } : {}),
        directory: entries.map((entry, index) => ({ id: entry.id, title: entry.title, level: entry.level, parentId: entry.parentId, startPage: entry.startPage, endPage: entry.endPage, sortOrder: index + 1 })),
        counts: counts ? { lines: counts.lineCount, vocabularies: counts.vocabCount, knowledgePoints: counts.grammarCount, exercises: counts.exerciseCount } : null,
      }));
    });
}
