import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const dir = process.argv[2];
assert(dir);
const filename = 'Stories.ePuB';
const userId = 'student_web_01';
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
try {
  assert((await repo.updateLearnerProfile(userId, { targetLanguage: 'en' })).ok);
  await Bun.write(dir + '/initial.db', db.serialize());
  const result = await repo.importDocumentFile({
    userId, kind: 'epub', filename, bytes: await Bun.file(dir + '/' + filename).bytes(),
  });
  if (!result.ok) throw result.error;
  const { book, toc, document } = result.value;
  const segments = db.query(
    'SELECT ord, text, start_offset, end_offset FROM content_segments WHERE document_id=? ORDER BY ord',
  ).all(document.id);
  await Bun.write(dir + '/reference.json', JSON.stringify({ book, toc, segments, content: document.content }));
} finally {
  db.close();
}
