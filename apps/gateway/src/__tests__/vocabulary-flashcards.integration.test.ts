import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { VocabularyCollectionSchema, VocabularyEntrySchema, FlashcardSchema } from '@lexdistill/protocol';
import { z } from 'zod';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { createDictionaryRoutes } from '../modules/dictionary/http/dictionary-routes.js';
import { createReviewRoutes } from '../modules/review/http/review-routes.js';

describe('教材词汇 → 词汇库 → 复习：真实数据库与 HTTP', () => {
  let repo: DrizzleLearnerRepository;
  let app: Hono;
  const userId = 'vocabulary-owner';
  const scope = { documentId: 'vocabulary-book', chapterId: 'chapter-1' };
  const request = (url: string, body: unknown) => app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const count = () => repo.getRawDb().query<{ n: number }, [string]>('SELECT count(*) AS n FROM flashcards WHERE user_id=?').get(userId)!.n;

  beforeEach(async () => {
    repo = new DrizzleLearnerRepository(':memory:');
    const deps = { repo, server: new GatewayServer(repo), port: 0 };
    app = new Hono().route('/', createDictionaryRoutes(deps)).route('/', createReviewRoutes(deps));
    expect((await repo.seedTextbookTocSkeleton({ documentId: scope.documentId, userId, title: '实际教材', language: 'ja', sourceFingerprint: 'test-source',
      entries: [{ id: scope.chapterId, title: '第一课', level: 'lesson', startPage: 1 }, { id: 'chapter-2', title: '第二课', level: 'lesson', startPage: 3 }] })).ok).toBe(true);
    for (const [chapterId, meaning] of [[scope.chapterId, '吃（第一课）'], ['chapter-2', '用餐（第二课）']] as const) {
      expect((await repo.writeTextbookContent({ userId, documentId: scope.documentId, chapterId }, 'vocabulary', { items: [{ word: '食べる', reading: 'たべる', meaning, partOfSpeech: '动词', level: 'N5', examples: [{ text: 'ご飯を食べる。', translation: '吃饭。' }] }] })).ok).toBe(true);
    }
  });
  afterEach(() => repo.getRawDb().close());

  async function vocabularyId() {
    const response = await app.request(`/api/vocabulary/${userId}?lang=ja`);
    expect(response.status).toBe(200);
    const words = z.array(VocabularyEntrySchema).parse(await response.json());
    expect(words).toHaveLength(1);
    return words[0]!.id;
  }
  async function collect(id: string, source: object = scope) {
    const response = await request(`/api/vocabulary/${userId}/${id}/collect`, source);
    expect(response.status).toBe(200);
    return VocabularyCollectionSchema.parse(await response.json());
  }

  it('HTTP 拒绝重复提交旧到期时间', async () => {
    const { card } = await collect(await vocabularyId());
    const url = `/api/cards/${userId}/${card.id}/review`;
    const body = { rating: 'GOOD', expectedDueAt: card.fsrs.dueAt };
    expect((await request(url, body)).ok).toBe(true);
    expect((await request(url, body)).ok).toBe(false);
    expect(repo.getRawDb().query('SELECT count(*) AS n FROM review_schedule_events WHERE user_id=?').get(userId)).toEqual({ n: 1 });
  });

  it('复习非当前语种只增加卡片所属语种的活动', async () => {
    await repo.updateLearnerProfile(userId, { targetLanguage: 'en' });
    const { card } = await collect(await vocabularyId());
    expect((await request(`/api/cards/${userId}/${card.id}/review`, { rating: 'GOOD' })).ok).toBe(true);
    expect(repo.getRawDb().query('SELECT language, cards_reviewed_count FROM study_activity_logs WHERE user_id=?').all(userId))
      .toEqual([{ language: 'ja', cards_reviewed_count: 1 }]);
  });

  it('导入立即可查、按章节收藏、复习落库；再次收藏不重建也不覆盖用户修改', async () => {
    const id = await vocabularyId();
    const before = await repo.listVocabulary(userId, 'ja');
    expect(before.ok && before.value[0]!.collected).toBe(false);
    expect(before.ok && before.value[0]!.sources.map(source => source.chapterTitle)).toEqual(['第一课', '第二课']);
    expect(count()).toBe(0);
    const first = await collect(id, { ...scope, chapterId: 'chapter-2' });
    expect(first.created).toBe(true);
    expect(first.card.back).toBe('用餐（第二课）');
    expect(first.card.examples).toEqual([{ text: 'ご飯を食べる。', translation: '吃饭。' }]);
    expect(first.card.partOfSpeech).toBe('动词');
    expect(first.card.tags).toEqual(['教材生词']);
    const wordlists = await repo.listWordlists(userId, 'ja');
    expect(wordlists.ok && wordlists.value.flatMap(group => group.words).find(word => word.entryId === 'n5_ja_taberu')?.collected).toBe(true);
    expect(first.card.sourceEntryId).toBeUndefined();
    const reviewed = await request(`/api/cards/${userId}/${first.card.id}/review`, { rating: 'GOOD' });
    expect(reviewed.status).toBe(200);
    const state = repo.getRawDb().query<{ fsrs: string }, [string]>('SELECT fsrs FROM flashcards WHERE id=?').get(first.card.id)!.fsrs;
    repo.getRawDb().query('UPDATE flashcards SET back=? WHERE id=?').run('我的词义笔记', first.card.id);
    const repeated = await collect(id);
    expect(repeated.created).toBe(false);
    expect(repeated.card.id).toBe(first.card.id);
    expect(repeated.card.back).toBe('我的词义笔记');
    expect(JSON.stringify(repeated.card.fsrs)).toBe(state);
    expect(count()).toBe(1);
    const cards = z.array(FlashcardSchema).parse(await (await app.request(`/api/cards/${userId}?lang=ja`)).json());
    expect(cards[0]!.vocabularyId).toBe(id);
    expect(cards[0]!.fsrs.reps).toBe(1);
    expect(repo.getRawDb().query<{ n: number }, [string]>('SELECT count(*) AS n FROM review_schedule_events WHERE card_id=?').get(first.card.id)!.n).toBe(1);
    const saved = await repo.listVocabulary(userId, 'ja', scope);
    expect(saved.ok && saved.value[0]!.collected).toBe(true);
  });

  it('教材、词典和已接受的词汇草稿复用卡片，词典出处仍独立保存', async () => {
    const id = await vocabularyId(), first = await collect(id);
    const dictionary = await repo.collectDictionaryEntry(userId, 'n5_ja_taberu');
    expect(dictionary.ok && dictionary.value.created).toBe(false);
    expect(dictionary.ok && dictionary.value.card.id).toBe(first.card.id);
    expect(dictionary.ok && dictionary.value.card.vocabularyId).toBe(id);
    expect(dictionary.ok && dictionary.value.card.sourceEntryId).toBe('n5_ja_taberu');
    const proposed = await repo.proposeCardDrafts([{ userId, language: 'ja', headword: '食べる', reading: 'たべる', meanings: ['不同草稿释义'], source: 'agent' }]);
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    const accepted = await repo.acceptCardDraft(userId, proposed.value[0]!.id);
    expect(accepted.ok && accepted.value.cardId).toBe(first.card.id);
    expect(count()).toBe(1);
    const after = await repo.getFlashcard(userId, first.card.id);
    expect(after.ok && after.value.back).toBe('吃（第一课）');
    expect((await repo.listVocabulary(userId, 'ja')).ok).toBe(true);
  });

  it('旧卡片无读音也能准确关联，保留旧卡 ID 与复习状态', async () => {
    const fsrs = { stability: 8, difficulty: 4, reps: 7, lapses: 1, state: 'REVIEW' as const, dueAt: '2030-01-01T00:00:00.000Z' };
    repo.getRawDb().query(`INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs) VALUES ('legacy-null',?,'en','VOCABULARY','apple','旧释义','[]',?)`).run(userId, JSON.stringify(fsrs));
    const proposed = await repo.proposeCardDrafts([{ userId, language: 'en', headword: 'apple', meanings: ['苹果'], source: 'agent' }]);
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    const accepted = await repo.acceptCardDraft(userId, proposed.value[0]!.id);
    expect(accepted.ok && accepted.value.cardId).toBe('legacy-null');
    const linked = await repo.getFlashcard(userId, 'legacy-null');
    expect(linked.ok && linked.value.fsrs).toEqual(fsrs);
    expect(linked.ok && linked.value.back).toBe('旧释义');
    expect(linked.ok && linked.value.vocabularyId).toBeTruthy();
  });

  it('收藏前核对教材、已有卡和全局词条的语种，错误关联不得返回成功', async () => {
    const id = await vocabularyId();
    const db = repo.getRawDb();
    db.run("UPDATE documents SET language='en' WHERE id=?", [scope.documentId]);
    expect((await request(`/api/vocabulary/${userId}/${id}/collect`, scope)).ok).toBe(false);
    expect(count()).toBe(0);
    const { card } = await collect(id, {});
    db.run("UPDATE flashcards SET language='en' WHERE id=?", [card.id]);
    expect((await request(`/api/vocabulary/${userId}/${id}/collect`, {})).ok).toBe(false);
    expect(count()).toBe(1);
  });

  it('跨用户、错误教材章节、非法语种被拒绝，不产生卡片或修改词条', async () => {
    const id = await vocabularyId();
    expect((await request(`/api/vocabulary/intruder/${id}/collect`, {})).ok).toBe(false);
    expect((await request(`/api/vocabulary/${userId}/${id}/collect`, { ...scope, chapterId: 'missing' })).ok).toBe(false);
    expect((await request(`/api/vocabulary/${userId}/${id}/collect`, { documentId: 'someone-elses-book' })).ok).toBe(false);
    expect((await request(`/api/vocabulary/${userId}/${id}/collect`, { chapterId: scope.chapterId })).status).toBe(400);
    expect((await app.request(`/api/vocabulary/${userId}?lang=unknown`)).status).toBe(400);
    expect(await (await app.request('/api/vocabulary/intruder?lang=ja')).json()).toEqual([]);
    expect(await (await app.request(`/api/vocabulary/${userId}?lang=en`)).json()).toEqual([]);
    expect(count()).toBe(0);
  });

  it('词汇草稿接受失败时回滚词条与卡片；HTTP 写入失败不会返回成功', async () => {
    const proposed = await repo.proposeCardDrafts([{ userId, language: 'ja', headword: '新しい', reading: 'あたらしい', meanings: ['新的'], source: 'agent' }]);
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    repo.getRawDb().run(`CREATE TRIGGER fail_accept BEFORE UPDATE ON card_drafts WHEN NEW.status='accepted' BEGIN SELECT RAISE(ABORT,'test rollback'); END`);
    expect((await repo.acceptCardDraft(userId, proposed.value[0]!.id)).ok).toBe(false);
    expect(count()).toBe(0);
    expect(repo.getRawDb().query<{ n: number }, [string]>('SELECT count(*) AS n FROM global_vocabulary WHERE user_id=?').get(userId)!.n).toBe(1);
    const pending = await repo.listCardDrafts(userId, 'ja');
    expect(pending.ok && pending.value[0]!.status).toBe('pending');
    const first = await collect(await vocabularyId());
    expect((await request(`/api/cards/intruder`, first.card)).status).toBe(400);
    expect((await request(`/api/cards/${userId}`, { ...first.card, id: 'duplicate-linked-card' })).ok).toBe(false);
    expect(count()).toBe(1);
  });

  it('跨请求保持短期学习步进，第二次 GOOD 进入长期复习', async () => {
    const { card } = await collect(await vocabularyId());
    const url = `/api/cards/${userId}/${card.id}/review`;
    const submit = async () => {
      const response = await request(url, { rating: 'GOOD' });
      expect(response.status).toBe(200);
      return z.object({ nextFsrs: FlashcardSchema.shape.fsrs }).parse(await response.json()).nextFsrs;
    };
    const first = await submit();
    expect(first.state).toBe('LEARNING');
    expect(first.learningSteps).toBe(1);
    expect(Date.parse(first.dueAt) - Date.parse(first.lastReviewedAt!)).toBe(600_000);
    const second = await submit();
    expect(second.state).toBe('REVIEW');
    expect(second.scheduledDays).toBeGreaterThan(0);
    expect(second.reps).toBe(2);
    const stored = await repo.getFlashcard(userId, card.id);
    expect(stored.ok && stored.value.fsrs).toEqual(second);
  });

  it('先选出到期卡再限制数量，避免排在未来卡之后的到期卡被漏掉', async () => {
    const { card } = await collect(await vocabularyId());
    const { vocabularyId: _id, ...plain } = card;
    const future = '2099-01-01T00:00:00.000Z';
    const past = '2000-01-01T00:00:00.000Z';
    for (const [id, dueAt] of [['a', future], ['b', future], ['z', past]] as const) {
      expect((await repo.saveCard({ ...plain, id, language: 'en', fsrs: { ...card.fsrs, dueAt } })).ok).toBe(true);
    }
    const result = await repo.getDueCards(userId, 1, { language: 'en', dueOnly: true });
    expect(result.ok && result.value.map(entry => entry.id)).toEqual(['z']);
  });

  it('新卡初始化与评分由服务端负责，重存卡面不会抹掉复习进度', async () => {
    const { card } = await collect(await vocabularyId());
    const url = `/api/cards/${userId}`;
    const { fsrs: _fsrs, vocabularyId: _link, ...content } = card;
    const draft = { ...content, id: 'new-study-card' };
    expect((await request(url, draft)).status).toBe(200);
    const response = await request(`${url}/${draft.id}/review`, { rating: 'EASY' });
    const { nextFsrs } = z.object({ nextFsrs: FlashcardSchema.shape.fsrs }).parse(await response.json());
    expect(nextFsrs.reps).toBe(1);
    expect((await request(url, { ...draft, back: '改过的释义', fsrs: card.fsrs })).status).toBe(200);
    const updated = await repo.getFlashcard(userId, draft.id);
    expect(updated.ok && updated.value.back).toBe('改过的释义');
    expect(updated.ok && updated.value.fsrs).toEqual(nextFsrs);
  });

  it('复习直接读取所属单卡，超过200张卡、不同语种仍可复习，跨用户仍拒绝', async () => {
    const first = await collect(await vocabularyId());
    const sqlite = repo.getRawDb();
    sqlite.transaction(() => { for (let i = 0; i < 205; i++) sqlite.query('INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs) VALUES (?,?,?,?,?,?,?,?)').run(`earlier-${i}`, userId, 'en', 'VOCABULARY', `word-${i}`, 'meaning', '[]', JSON.stringify(first.card.fsrs)); })();
    expect((await request(`/api/cards/${userId}/earlier-204/review`, { rating: 'GOOD' })).status).toBe(200);
    expect((await request('/api/cards/intruder/earlier-204/review', { rating: 'GOOD' })).ok).toBe(false);
  });
});
