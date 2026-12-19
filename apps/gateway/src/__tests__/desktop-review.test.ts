import { expect, test } from 'bun:test';
import { desktopReviewPipe } from '../bootstrap/desktop-review.js';
import { createShutdownCommandParser } from '../bootstrap/shutdown-control.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { reviewCard } from '../modules/review/public.js';

test('coalesced and fragmented review receipts keep their owner and shutdown command', async () => {
  const ids: string[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), frame => ids.push(JSON.parse(frame.split(' ')[2]!).id));
  let stopped = 0;
  const parser = createShutdownCommandParser(() => stopped++, pipe.receive);
  const input = { cardId: 'id', userId: 'u', rating: 'GOOD', expectedDueAt: 'due', expectedReps: 0 } as const;
  const first = pipe.grade(input);
  const second = pipe.grade({ ...input, cardId: 'other' });
  parser.push('x'.repeat(4096) + 'shutdown\n@rev');
  parser.push('iew {"id":"' + ids[1] + '","error":"missing"}\n@review {"id":"' + ids[0] + '","error":"stale"}\r\nshutdown\n');
  const [a, b] = await Promise.all([first, second]);
  expect(stopped).toBe(1);
  expect(!a.ok && a.error.code).toBe('E_STALE_REVIEW');
  expect(!b.ok && b.error.code).toBe('E_NOT_FOUND');
});

test('a closed desktop pipe cannot cause a second write via the standalone scheduler', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  try {
    const pipe = desktopReviewPipe('a'.repeat(32), () => queueMicrotask(pipe.close));
    repo.nativeReview = pipe.grade;
    const userId = 'rc3';
    await repo.saveCard({ id: 'card', userId, type: 'VOCABULARY', front: '词', back: '义', tags: [] });
    const card = await repo.getFlashcard(userId, 'card');
    if (!card.ok) throw card.error;
    const result = await reviewCard(repo, userId, 'card', 'GOOD', card.value.fsrs.dueAt);
    expect(!result.ok && result.error.code).toBe('E_REVIEW_COMMIT');
    expect(repo.getRawDb().query("SELECT id FROM review_schedule_events WHERE user_id='rc3'").all()).toEqual([]);
  } finally { repo.getRawDb().close(); }
});
