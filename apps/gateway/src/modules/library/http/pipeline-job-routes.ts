import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { TextbookPipelineJobSnapshot } from '@lexdistill/protocol';
import type { TextbookPipelineJobRegistry } from '../application/pipeline-job-runner.js';
import { formatBusinessErrorResponse } from '../../../errors/http-error-handler.js';

const jobs = '/api/documents/:userId/textbook-pipeline-jobs';
export function createPipelineJobRoutes(registry: () => TextbookPipelineJobRegistry) {
  return new Hono()
    .get(`${jobs}/active`, async (c) => {
      try {
        const userId = c.req.param('userId');
        const activeJob = registry().getActive(userId);
        if (activeJob) await registry().authorize(userId, activeJob.jobId, 'read', activeJob);
        return c.json({ activeJob });
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'getActivePipelineJob');
      }
    })
    .get(`${jobs}/:jobId`, async (c) => {
      try {
        const { jobId, userId } = c.req.param();
        return c.json((await registry().authorize(userId, jobId, 'read')).snapshot);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'getPipelineJob');
      }
    })
    .post(`${jobs}/:jobId/cancel`, async (c) => {
      try {
        const { jobId, userId } = c.req.param();
        const jobs = registry();
        const access = await jobs.authorize(userId, jobId, 'cancel');
        if (!access.abort) return c.json(access.snapshot);
        const result = await jobs.cancel(jobId);
        if (!result.ok) throw result.error;
        return c.json((await jobs.authorize(userId, jobId, 'read', result.value)).snapshot);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'cancelPipelineJob');
      }
    })
    .get(`${jobs}/:jobId/events`, async (c) => {
      const { jobId, userId } = c.req.param();
      const jobs = registry();
      try {
        await jobs.authorize(userId, jobId, 'watch');
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'subscribePipelineJob');
      }
      return streamSSE(c, async (stream) => {
        // Only one write can be in flight. A slow subscriber needs the most recent
        // complete snapshot, not an unbounded queue of intervening model activity.
        const current: { latest?: TextbookPipelineJobSnapshot } = {};
        let wake = Promise.withResolvers<void>();
        const unsubscribe = jobs.subscribe(jobId, (snapshot) => {
          current.latest = snapshot;
          wake.resolve();
        });
        stream.onAbort(() => {
          unsubscribe();
          wake.resolve();
        });
        let initial = true;
        try {
          while (!stream.aborted) {
            await wake.promise;
            if (stream.aborted || !current.latest) return;
            const frame = current.latest;
            delete current.latest;
            wake = Promise.withResolvers<void>();
            const { snapshot } = await jobs.authorize(userId, jobId, 'watch', frame);
            if (stream.aborted) return;
            const terminal = snapshot.status !== 'running';
            await stream.writeSSE({
              event: initial || terminal ? 'pipeline.snapshot' : 'pipeline.progress',
              data: JSON.stringify(snapshot),
            });
            if (terminal) return;
            initial = false;
          }
        } finally {
          unsubscribe();
        }
      });
    });
}
