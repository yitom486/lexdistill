import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { extractWebArticle } from '../../../apps/gateway/src/modules/library/application/document-import/url-reader.ts';

const dir = process.argv[2];
assert(dir);
const userId = 'student_web_01';
const repo = new DrizzleLearnerRepository(':memory:');
try {
  assert((await repo.updateLearnerProfile(userId, { targetLanguage: 'en' })).ok);
  await Bun.write(dir + '/initial.db', repo.getRawDb().serialize());
  const filename = 'Short.mobi';
  const result = await repo.importDocumentFile({
    userId, filename, kind: 'mobi', bytes: await Bun.file(dir + '/' + filename).bytes(),
  });
  if (!result.ok) throw result.error;
  const html = await Bun.file(dir + '/article.html').text();
  const fetcher = Object.assign(async () => new Response(html, { headers: { 'Content-Type': 'text/html' } }), { preconnect: fetch.preconnect });
  const article = await extractWebArticle('https://93.184.216.34/story', fetcher);
  const { book, document, task } = result.value;
  await Bun.write(dir + '/reference.json', JSON.stringify({
    book, content: document.content, publisher: document.sourcePublisher, status: task.status, article,
  }));
} finally { repo.getRawDb().close(); }
