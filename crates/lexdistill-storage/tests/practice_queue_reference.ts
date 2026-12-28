import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const userId = 'student_web_01';
const questions = ['  first  ', '', '語'.repeat(250)].map((content, i) => ({
  id: 'q' + i, type: 'MULTIPLE_CHOICE' as const, prompt: 'Prompt ' + i, content,
  correctAnswer: i === 1 ? '' : 'A', explanation: ['  Details ', '', '文'.repeat(840)][i]!,
  testedSkillId: i === 1 ? '' : 'skill', difficultyTier: 2,
}));
const saved = await repo.collectPracticeQuestions({ userId, title: 'Queue', questions });
if (!saved.ok) throw saved.error;
const id = saved.value.collection.id;
const ids = saved.value.items.map(item => item.id);
const language = (db.query('SELECT language FROM practice_collections WHERE id=?').get(id) as {language:string}).language;
db.run('UPDATE practice_items SET skill_ids=? WHERE id=?', [JSON.stringify(['a','b','c','d']), ids[0]!]);
const collections = await repo.listPracticeCollections(userId);
const items = await repo.listPracticeItems(userId, id);
if (!collections.ok) throw collections.error;
if (!items.ok) throw items.error;
db.run('VACUUM INTO ?', [path]);
const result = await repo.convertPracticeItemsToCards(userId, ids);
if (!result.ok) throw result.error;
const cards = db.query("SELECT type, front, back, tags FROM flashcards WHERE id LIKE 'card_pq_%' ORDER BY front").all();
assert.equal(cards.length, 3);
await Bun.write(output, JSON.stringify({id, language, ids, cards,
  collections: collections.value.map(({id,title,intent,createdAt}) => ({id,title,intent,createdAt})),
  items: items.value.map(({id,collectionId,question,skillIds,sortOrder}) => {
    const {prompt,content,correctAnswer,explanation,testedSkillId} = question;
    return { id,collectionId,question:{prompt,content,correctAnswer,explanation,testedSkillId},skillIds,sortOrder };
  }),
}));
db.close();
