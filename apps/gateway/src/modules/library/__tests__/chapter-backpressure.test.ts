import { expect, it } from 'bun:test';
import { BusinessError } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import { harnessInjection, stubPoolDriver } from './agentpool-pipeline-harness.js';
import { deferred, submitRequired } from './textbook-pipeline-fixtures.js';

for (const [code, message] of [['E_ACP_RATE_LIMIT','运行时已限流'], ['E_ACP_PROVIDER_FAILED','模型报告失败']] as const)
for (const mode of ['in-flight', 'preparing', 'repair'] as const) {
  it('stops new chapter dispatches on ' + code + ' while another worker is ' + mode, async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    const both = deferred(),
      limited = deferred();
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const asks: number[] = [];
    const driver = stubPoolDriver({
      ask: async lease => {
        asks.push(lease.agentIndex);
        if (lease.agentIndex === 0) {
          await both.promise;
          throw new BusinessError(code, message, 'AGENT_RUNTIME');
        }
        both.resolve();
        await limited.promise;
        return { stopReason: 'end_turn', text: '' };
      },
    });
    const harness = harnessInjection(
      repo,
      new Map([
        [
          'b',
          async scope => {
            if (mode === 'preparing') {
              both.resolve();
              await limited.promise;
            }
            if (mode !== 'repair')
              await submitRequired((raw, kind) => scope.submission.execute(kind, raw, kind));
          },
        ],
      ]),
      driver,
    );
    const input = {
      ...harness.extra,
      userId: 'owner',
      documentId: 'batch',
      title: '课程',
      language: 'ja',
      tocEntries: ids.map((id, i) => ({ id, title: '课' + id, level: 'lesson' as const, startPage: i + 1 })),
      lessonJobs: ids.map(lessonId => ({ lessonId, text: lessonId })),
      poolSize: 2,
      modelRetries: 1,
    };
    try {
      const result = await repo.executeTextbookPipeline({
        ...input,
        onProgress: event => {
          if (event.stage === 'failed' && event.lessonId === 'a') limited.resolve();
        },
      });
      expect(result.ok && result.value.task.status).toBe('failed');
      expect(asks).toEqual(mode === 'preparing' ? [0] : [0, 1]);
      expect(result.ok && result.value.successfulLessons).toBe(mode === 'in-flight' ? 1 : 0);
      expect(result.ok && result.value.errors.every(item => item.error.includes(message))).toBe(true);
      const rows = repo
        .getRawDb()
        .query('SELECT state,attempts FROM textbook_chapter_requests ORDER BY chapter_id')
        .all();
      expect(rows[0]).toEqual({ state: 'pending', attempts: 1 });
      expect(rows[1]).toEqual(
        mode === 'preparing'
          ? { state: 'prepared', attempts: 0 }
          : { state: mode === 'repair' ? 'settled' : 'committed', attempts: 1 },
      );
      for (const row of rows.slice(2)) expect(row).toEqual({ state: 'prepared', attempts: 0 });
      const blocked = await repo.executeTextbookPipeline(input);
      expect(blocked.ok).toBe(false);
      expect(asks.length).toBe(mode === 'preparing' ? 1 : 2);
      expect(driver.finishes).toHaveLength(2);
    } finally {
      both.resolve();
      limited.resolve();
      repo.getRawDb().close();
    }
  });
}
