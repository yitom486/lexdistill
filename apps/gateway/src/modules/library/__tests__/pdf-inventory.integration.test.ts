import { describe, expect, it } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import { harnessInjection, type ChapterScript } from './agentpool-pipeline-harness.js';
import { pinProcessToTestRuntime } from './pdf-test-runtime.js';

pinProcessToTestRuntime();
const labels = ['amber', 'cedar', 'elm', 'pine'];
const exercise = (word: string) => ({
  type: 'CHOICE', prompt: 'Choose the meaning of ' + word, options: ['A', 'B'],
  answer: 'A', explanation: 'A is the meaning of ' + word, difficultyTier: 1, difficultyReason: 'word recognition',
});
async function run(script: ChapterScript, retries = 0, extraPage?: string) {
  const doc = await PDFDocument.create();
  doc.addPage().drawText(labels.map((word, i) => (i + 7) + '. Choose the meaning of ' + word).join('\n'));
  if (extraPage) doc.addPage().drawText(extraPage);
  const repo = new DrizzleLearnerRepository(':memory:');
  try {
    const h = harnessInjection(repo, new Map([['unit', script]]));
    const result = await repo.executeTextbookPipeline({
      userId: 'tester', title: '植物', language: 'en', documentId: 'sample', pdf: await doc.save(),
      tocEntries: [{ id: 'unit', title: 'Words', level: 'lesson', startPage: 1, endPage: extraPage ? 2 : 1 }],
      poolSize: 1, modelRetries: retries, ...h.extra,
    });
    if (!result.ok) throw result.error;
    const rows = repo.getRawDb().query('SELECT prompt FROM textbook_exercise_items ORDER BY ord').all();
    return { ...result.value, rows, asks: h.driver.asks };
  } finally { repo.getRawDb().close(); }
}

describe('PDF source inventory', () => {
  it('does not mark a page ready merely because some questions were saved', async () => {
    const out = await run(async scope => {
      await scope.submission.execute('exercises', { items: labels.slice(0, 2).map(exercise) }, 'partial');
    });
    expect(out.allLessonsReady).toBe(false);
    expect(out.rows).toHaveLength(0);
    expect(out.errors[0]?.error).toContain('清单');
  });

  const inventory = { groups: [{ page: 1, kind: 'exercises', count: labels.length, anchors: labels }] };
  it('refuses an unsupported key even when the row count is perfect', async () => {
    const out = await run(async scope => {
      await scope.submission.execute('inventory', inventory, 'plan');
      const items = labels.map(label => ({ ...exercise(label), explanation: 'placeholder' }));
      await scope.submission.execute('exercises', { items }, 'batch');
    });
    expect(out.errors[0]?.error).toContain('逐题');
    expect(out.rows).toEqual([]);
  });

  it('flags a uniform key for review without rewriting it, irrespective of the chosen position', async () => {
    const out = await run(async scope => {
      await scope.submission.execute('inventory', inventory, 'plan');
      const items = labels.map(label => ({ ...exercise(label), options: ['B','C','D','E','A'] }));
      await scope.submission.execute('exercises', { items }, 'batch');
    });
    expect(out.errors[0]?.error).toContain('位置完全相同');
    expect(out.rows).toEqual([]);
  });

  it('isolates the missing items, even with equal counts, replays, AI supplements and a reduced plan', async () => {
    const out = await run(async scope => {
      const submit = scope.submission;
      expect((await submit.execute('inventory', inventory, 'plan')).ok).toBe(true);
      await submit.execute('inventory', { groups: [{ ...inventory.groups[0], count: 1, anchors: ['amber'] }] }, 'shrink');
      const items = ['amber', 'cedar', 'elm', 'ash'].map(exercise);
      await submit.execute('exercises', { items }, 'one');
      await submit.execute('exercises', { items }, 'two');
      await submit.execute('exercises', { source: 'AI', items: [exercise('pine')] }, 'ai');
      const check = await submit.execute('inventory', { groups: [] }, 'check');
      expect(check.ok && check.value.items[0]).toMatchObject({ expected: 4, missing: [{ anchor: 'pine' }] });
    });
    expect(out.rows).toHaveLength(0);
    expect(out.errors[0]?.error).toContain('pine');
  });

  it('preserves the draft across bounded repair and accepts just the missing original exercise', async () => {
    let previous: Parameters<ChapterScript>[0] | undefined;
    const out = await run(async (scope, _, attempt) => {
      if (!attempt) {
        previous = scope;
        await scope.submission.execute('inventory', inventory, 'plan');
        await scope.submission.execute('exercises', { items: labels.slice(0, 3).map(exercise) }, 'batch');
      } else {
        expect(previous?.revoked).toBe(true);
        const read = await scope.submission.execute('exercises', { action: 'read' }, 'read');
        expect(read.ok && read.value.items.length).toBe(3);
        await scope.submission.execute('exercises', { items: [exercise('pine')] }, 'repair');
      }
    }, 1);
    expect(out.asks).toHaveLength(2);
    expect(out.asks[1]).toContain('缺 1 项');
    expect(out.rows).toEqual(labels.map(word => ({ prompt: exercise(word).prompt })));
    expect(out.allLessonsReady).toBe(true);
  });

  it('distinguishes accepted plans from missing writes and rejects an ambiguous re-count', async () => {
    const out = await run(async scope => {
      const submit = scope.submission;
      const plan = await submit.execute('inventory', inventory, 'plan');
      expect(plan.ok && plan.value.items[0]).toMatchObject({ accepted: true, expected: 4 });
      const mixed = { groups: [{ ...inventory.groups[0], anchors: ['amber','cedar','elm','meaning of pine'] }] };
      expect((await submit.execute('inventory', mixed, 'mixed')).ok).toBe(false);
      const view = await submit.execute('inventory', { groups: [] }, 'read');
      expect(view.ok && view.value.items[0]).toMatchObject({ expected: 4 });
      await submit.execute('exercises', { items: labels.map(exercise) }, 'batch');
    });
    expect(out.allLessonsReady).toBe(true);
    expect(out.rows).toHaveLength(4);
  });

  it('re-anchors only a uniquely located missing fragment, without appending another question', async () => {
    const out = await run(async scope => {
      const original = '10. Choose the meaning of pine';
      const submit = scope.submission;
      const groups = [{ ...inventory.groups[0], anchors: [...labels.slice(0, 3), original] }];
      await submit.execute('inventory', { groups }, 'plan');
      await submit.execute('exercises', { items: labels.map(exercise) }, 'batch');
      const revise = (anchor: string, rpc: string) => submit.execute('inventory', {
        groups: [{ page: 1, kind: 'exercises', count: 1, anchors: [anchor], replaces: original }],
      }, rpc);
      expect((await revise('Choose', 'ambiguous')).ok).toBe(false);
      expect((await revise('cedar', 'different')).ok).toBe(false);
      const fixed = await revise('pine', 'fix');
      expect(fixed.ok && fixed.value.items[0]).toMatchObject({ expected: 4, missing: [], extra: [] });
    });
    expect(out.rows).toHaveLength(4);
    expect(out.allLessonsReady).toBe(true);
  });

  it('checks separate complete lines within one dialogue without demanding duplicate sentence rows', async () => {
    const out = await run(async scope => {
      const groups = [{ page: 1, kind: 'sentences', count: 2, anchors: ['meaning of amber', 'Choose the meaning of cedar'] }];
      await scope.submission.execute('inventory', { groups }, 'plan');
      const text = 'Choose the meaning of amber\nChoose the meaning of cedar';
      await scope.submission.execute('sentences', { items: [{ text }] }, 'batch');
      const result = await scope.submission.execute('inventory', { groups: [] }, 'check');
      expect(result.ok && result.value.items[0]).toMatchObject({ expected: 2, missing: [], extra: [] });
    });
    expect(out.allLessonsReady).toBe(true);
  });

  it('does not use a partial phrase or two anchors on one line to conceal an omission', async () => {
    for (const anchor of ['cedar', 'Choose the meaning of amber']) {
      const out = await run(async scope => {
        const groups = [{ page: 1, kind: 'sentences', count: 2, anchors: ['meaning of amber', anchor] }];
        await scope.submission.execute('inventory', { groups }, 'plan');
        const text = 'Choose the meaning of amber\nChoose the meaning of cedar';
        await scope.submission.execute('sentences', { items: [{ text }] }, 'batch');
      });
      expect(out.allLessonsReady).toBe(false);
    }
  });

  it('binds a separate option page to its questions without adding duplicate questions', async () => {
    const out = await run(async scope => {
      const groups = [...inventory.groups, { page: 2, kind: 'options', count: 4, anchors: labels.map(v => v + ' color') }];
      const plan = await scope.submission.execute('inventory', { groups }, 'plan');
      if (!plan.ok) throw plan.error;
      await scope.submission.execute('exercises', { items: labels.map((word, i) => ({
        ...exercise(word), options: [word + ' color', word + ' tree'], answer: word + (i === 0 ? ' color' : ' tree'),
        explanation: i === 0 ? 'A yellowish shade.' : word + ' names a tree.',
      })) }, 'items');
    }, 0, labels.map(v => v + ' color / ' + v + ' tree').join('\n'));
    expect(out.allLessonsReady).toBe(true);
    expect(out.rows).toHaveLength(4);
  });

  it('rejects invented source fragments and wrong pages before any learning asset is committed', async () => {
    const out = await run(async scope => {
      for (const [page, anchor] of [[2, 'amber'], [1, 'missing']] as const) {
        const reply = await scope.submission.execute('inventory', {
          groups: [{ page, count: 1, anchors: [anchor], kind: 'exercises' }],
        }, anchor);
        expect(reply.ok).toBe(false);
      }
    });
    expect(out.allLessonsReady).toBe(false);
    expect(out.rows).toEqual([]);
  });
});
