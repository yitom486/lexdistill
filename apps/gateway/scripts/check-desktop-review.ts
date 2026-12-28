// Driven by the desktop Rust pipe test against a private, temporary database.
import assert from 'node:assert/strict';
import { checkDesktopPrinted } from './check-desktop-printed.js';
import { checkDesktopDirectory } from './check-desktop-directory.js';
import { checkPipeline } from './check-desktop-pipeline.js';
import { checkGenerationHttp } from './check-desktop-generation.js';
import { checkDesktopGrading } from './check-desktop-grading.js';
import { checkAssessmentPreviews } from './check-desktop-preview.js';
import { checkAgentSdk } from './check-desktop-agent-runtime.js';
import { checkAgentHttp } from './check-desktop-agent.js';
import { checkContentHttp } from './check-desktop-content.js';
import { checkCurriculumHttp } from './check-desktop-curriculum.js';
import { checkPracticeHttp, checkDesktopAnalysis } from './check-desktop-practice.js';
import { checkVocabularyHttp, checkVocabularyTools } from './check-desktop-vocabulary.js';
import { checkDictionaryHttp, checkDictionaryTools } from './check-desktop-dictionary.js';
import { checkCardHttp, checkCardTools } from './check-desktop-cards.js';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { FlashcardSchema, VerifiedTextbookInspectionSchema } from '@lexdistill/protocol';
import { SavedTextbookContentSchema } from '@lexdistill/document-model';

const source = process.argv.includes('--source');
if (source) {
  assert(process.env.LEXDISTILL_DB && process.env.LEXDISTILL_REVIEW_PIPE, 'requires the isolated Rust host');
  await import('../src/sidecar.js');
}
const base = 'http://127.0.0.1:' + process.env.GATEWAY_PORT;
const userId = 'rc3_user';
const url = base + '/api/cards/' + userId;
const post = (endpoint: string, data: object) => fetch(endpoint, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  signal: AbortSignal.timeout(7000),
});
// Compare the actual host to the standalone writer. A second opener must see
// the first job even when the two requests are sent before either reply arrives.
async function checkCheckpointParity() {
  const { drizzleRepo } = await import('../src/index.js');
  const { DrizzleLearnerRepository } = await import('../src/infrastructure/drizzle-learner-repository.js');
  const reference = new DrizzleLearnerRepository(':memory:');
  const db = drizzleRepo.getRawDb();
  const entries = Array.from({ length: 180 }, (_, i) => ({
    id: 'chapter-number-' + i, title: 'Lesson ' + i, level: 'lesson' as const, startPage: i + 1,
  }));
  const input = { documentId: 'long-book', title: 'Reading', filename: 'Reading.pdf', userId: 'student_web_01',
    language: 'en', inputVersion: 'b'.repeat(64), entries, chapterIds: entries.map(entry => entry.id) };
  const manifest = (repo: typeof reference) => {
    const row = repo.getRawDb().query<{ chapters_json: string }, []>(
      "SELECT chapters_json FROM documents WHERE id='long-book'").get();
    assert(row);
    return JSON.parse(row.chapters_json);
  };
  try {
    const expected = await reference.openTextbookImport(input);
    assert(expected.ok);
    const [first, retry] = await Promise.all([
      drizzleRepo.openTextbookImport(input), drizzleRepo.openTextbookImport(input),
    ]);
    assert(first.ok && retry.ok);
    assert.deepEqual(first.value, retry.value);
    assert.deepEqual(first.value.outline, expected.value.outline);
    const expectedChapters = manifest(reference);
    assert.deepEqual(manifest(drizzleRepo), expectedChapters);

    // Simulate a restart with enough committed IDs to exceed the old 2 KiB limit.
    const ready = entries.map((_, i) => ({ ...expectedChapters[i], status: 'ready' }));
    db.run("UPDATE documents SET chapters_json=? WHERE id='long-book'", [JSON.stringify(ready)]);
    db.run(`UPDATE textbook_chapter_requests SET state='committed',attempt_id='received-'||chapter_id,attempts=1
      WHERE document_id='long-book'`);
    const resumed = await drizzleRepo.openTextbookImport(input);
    assert(resumed.ok);
    assert.equal(resumed.value.task.id, first.value.task.id);
    assert.deepEqual(resumed.value.committed, input.chapterIds);
  } finally { reference.getRawDb().close(); }
}

// Same buffered commands, two isolated stores. Compare the projected chapter,
// the public save receipt and the indexed text rather than just row counts.
async function checkLessonParity() {
  const { drizzleRepo } = await import('../src/index.js');
  const { DrizzleLearnerRepository } = await import('../src/infrastructure/drizzle-learner-repository.js');
  const reference = new DrizzleLearnerRepository(':memory:');
  const home = { userId: 'student_web_01', documentId: 'parity', chapterId: 'a' };
  const fixture = fileURLToPath(new URL('../src/modules/library/__tests__/fixtures/smoke-native-2lessons.pdf', import.meta.url));
  const pdf = new Uint8Array(await Bun.file(fixture).arrayBuffer());
  const sourceFingerprint = createHash('sha256').update(pdf).digest('hex');
  const plan = { sourceFingerprint, userId: home.userId, documentId: home.documentId, language: 'ja', title: 'Lesson', filename: 'test.pdf',
    inputVersion: 'a'.repeat(64), chapterIds: ['a', 'b'],
    entries: ['a', 'b'].map((id, i) => ({ id, level: 'lesson' as const, title: 'Part ' + id, startPage: i + 1 })) };
  const examples = [{ text: '朝です。', translation: '早上。' }];
  const changes = [
    { kind: 'vocabulary', id: 'v', action: 'add', input: { items: [
      { word: '朝', reading: 'あさ', meaning: '早晨', level: 'N5', pitch: '1', partOfSpeech: '名词',
        explanation: '早晨', usage: '今朝', contextNote: '时间', examples },
    ] } },
    { kind: 'grammar', id: 'g', action: 'add', input: { items: [
      { title: 'です', explanation: '判断句', connection: '名词', aiExplanation: '礼貌表达', examples },
    ] } },
    { kind: 'articles', id: 'p', action: 'add', input: { items: [
      { title: 'Morning', text: 'Good morning. '.repeat(720), translation: '早上好。' },
    ] } },
    { kind: 'sentences', id: 's', action: 'add', input: { items: [
      { text: 'おはよう。', translation: '早。', speaker: 'A', explanation: '问候语' },
    ], source: 'AI' } },
    { kind: 'exercises', id: 'q1', action: 'add', input: { items: [
      { type: 'MATCHING', prompt: '配对', left: ['朝'], right: ['早晨'], answer: [{ left: '朝', right: '早晨' }],
        difficultyTier: 1, difficultyReason: '识词', explanation: '时间' },
    ] } },
    { kind: 'exercises', id: 'q2', action: 'add', input: { items: [
      { type: 'WRITING', prompt: '问候朋友', gradingNotes: '符合语境', difficultyTier: 2, difficultyReason: '表达' },
    ], source: 'AI' } },
    { kind: 'material', id: 'm', action: 'add', input: { text: '  问候  ' } },
  ] as const;
  const save = async (repo: typeof reference) => {
    const db = repo.getRawDb();
    const opened = await repo.openTextbookImport(plan);
    assert(opened.ok, JSON.stringify(opened));
    db.run(`INSERT INTO global_vocabulary(id,user_id,language,word,reading,meaning,created_at)
      VALUES('parity-word','student_web_01','ja','朝','あさ','原义','2026-12-26T00:00:00.000Z')`);
    const attempt = { ...home, taskId: opened.value.task.id, attemptId: 'parity-try' };
    const claim = await repo.transitionChapterRequest(attempt, { state: 'pending', maxAttempts: 1 });
    assert(claim.ok, JSON.stringify(claim));
    const saved = await repo.commitTextbookLesson(attempt, changes);
    assert(saved.ok && !saved.value.allLessonsReady, JSON.stringify(saved));
    const chapter = await repo.readTextbookChapter(home);
    assert(chapter.ok);
    const index = db.query("SELECT * FROM textbook_fts WHERE document_id='parity' ORDER BY ref").all();
    assert.equal(index.length, 3);
    assert.deepEqual(db.query("SELECT meaning FROM global_vocabulary WHERE id='parity-word'").get(), { meaning: '原义' });
    assert(!(await repo.commitTextbookLesson(attempt, changes)).ok);
    const stats = await repo.getTextbookAssetStats(home.documentId, home.userId);
    const outline = await repo.listTextbookLessonSlots(home.documentId, home.userId);
    assert(stats.ok && stats.value.lines === 2 && stats.value.readyLessons === 1, JSON.stringify(stats));
    assert(outline.ok && outline.value.length === 2 && outline.value[0]?.hasPassage, JSON.stringify(outline));
    const savedNode = await repo.readSavedTextbookChapter(home);
    assert(savedNode.ok, JSON.stringify(savedNode));
    const { readAt: _readAt, ...preview } = savedNode.value;
    const checked = await repo.inspectTextbookFingerprint(home.userId, sourceFingerprint);
    assert(checked.ok && checked.value.matchedDocument, JSON.stringify(checked));
    const { updatedAt: _updatedAt, ...match } = checked.value.matchedDocument;
    // Preview is an HTTP response. Optional undefined fields are absent on the wire.
    const response = SavedTextbookContentSchema.omit({ readAt: true }).parse(JSON.parse(JSON.stringify(preview)));
    return { receipt: saved.value, content: chapter.value, index, stats, outline, preview: response, match };
  };
  try {
    const actual = await save(drizzleRepo);
    assert.deepEqual(actual, await save(reference));
    const { LearningLibraryTool } = await import('../src/modules/library/tools/learning-library-tool.js');
    const tool = new LearningLibraryTool(drizzleRepo);
    const context = { userId: home.userId, sessionId: 'native-library' };
    const filter = { documentId: 'ready-book', language: 'en' as const };
    const raw = drizzleRepo.getRawDb();
    raw.run("UPDATE documents SET content='A🙂河' WHERE id='ready-book'");
    raw.run(`INSERT INTO annotations(id,document_id,user_id,kind,quote,start_offset,end_offset,created_by,created_at)
      VALUES ('pipe-note','ready-book','student_web_01','VOCAB','河',3,4,'USER','2026-12-27')`);
    const docs = await tool.execute({ action: 'list_documents', ...filter }, context);
    assert(docs.ok && docs.value.documents?.length === 1 && docs.value.documents[0]?.id === filter.documentId);
    const slice = await tool.execute({ action: 'get_document_slice', ...filter, start: 1, end: 4 }, context);
    assert(slice.ok && slice.value.slice === '🙂河');
    const notes = await tool.execute({ action: 'list_annotations', ...filter }, context);
    assert(notes.ok && notes.value.annotations?.[0]?.quote === '河' && !('userId' in notes.value.annotations[0]));
    // Identical live rows in independent databases. No FTS rebuild between writes and reads.
    const standalone = new LearningLibraryTool(reference);
    for (const [language, focus, quote] of [
      ['en', 'Footbridge', 'We crossed the Footbridge.'],
      ['ja', 'まで', '駅まで歩きました。'],
      ['ko', '학교', '저는 학교에 갑니다.'],
    ] as const) {
      const documentId = 'sources-' + language;
      const scope = { userId: home.userId, language, threadId: 'coach-' + language };
      const range = { language, documentId, sourceKind: 'user_import', limit: 8, offset: 0 };
      for (const repo of [drizzleRepo, reference]) {
        const db = repo.getRawDb();
        db.run(`INSERT INTO documents(id,user_id,title,language,source_kind,content,created_at,updated_at)
          VALUES(?,?,'Practice',?,'user_import',?,'now','zz')`,
          [documentId, home.userId, language, '字'.repeat(420) + focus + '語'.repeat(900)]);
        db.run(`INSERT INTO textbook_knowledge(id,document_id,chapter_id,ord,kind,title,explanation,examples_json,source)
          VALUES(?,?,'lesson',0,'GRAMMAR',?,'usage','[]','TEXTBOOK')`, ['point-' + language, documentId, focus]);
        for (const chapter of ['lesson', 'other']) {
          db.run(`INSERT INTO textbook_sentences(id,document_id,chapter_id,ord,text,source)
            VALUES(?,?,?,0,?,'TEXTBOOK')`, [chapter + '-' + language, documentId, chapter, quote]);
        }
      }
      const windows = await drizzleRepo.studyWindows(home.userId, range, focus);
      assert.deepEqual(windows, await reference.studyWindows(home.userId, range, focus));
      assert(windows.ok && windows.value[0]?.clippedStart && windows.value[0].clippedEnd);
      for (const input of [
        { action: 'search', query: focus.toLowerCase(), limit: 2 },
        { action: 'search', query: focus, limit: 2, offset: 2 },
        { action: 'discover', query: focus, quote },
        { action: 'cloze', quote, answer: focus },
      ] as const) {
        const args = { ...input, language, documentId, sourceKind: 'user_import' as const };
        const result = await tool.execute(args, context);
        assert(result.ok, JSON.stringify(result));
        assert.deepEqual(result, await standalone.execute(args, context));
        if (input.action === 'discover') {
          assert.deepEqual(result.value.points?.[0]?.examples, [{ ref: 'lesson-' + language, quote }]);
        }
      }
      const prepared = await drizzleRepo.coachCloze.prepare(scope, [], [focus]);
      assert.deepEqual(prepared, await reference.coachCloze.prepare(scope, [], [focus]));
      assert(prepared.ok && prepared.value.kind === 'focus' && prepared.value.quote === quote, JSON.stringify(prepared));
      const explore = await drizzleRepo.coachCloze.prepare(scope, [], []);
      assert(explore.ok && explore.value.kind === 'explore' && explore.value.sources[0]?.documentId === documentId);
      // Exercise the native projection through the real desktop pipe. The final
      // present/answer checks still run on the same SQLite writer as the mutation.
      const coach = drizzleRepo.coachCloze;
      const original = raw.query<{ target_language: string }, [string]>(
        'SELECT target_language FROM learner_profiles WHERE user_id=?').get(home.userId);
      raw.run(`INSERT INTO learner_profiles(user_id,target_language,updated_at) VALUES(?,?,'now')
        ON CONFLICT(user_id) DO UPDATE SET target_language=excluded.target_language`, [home.userId, language]);
      const exercise = { documentId, newsTitle: null, quote, answer: focus, ref: 'lesson-' + language, choices: null };
      assert.equal(await coach.pending(scope), null);
      assert.equal(await coach.inspect(scope, exercise, true), false);
      coach.present(scope, exercise, true);
      const question = await coach.pending(scope);
      assert(question && question.quote === quote && question.answer === focus);
      assert.deepEqual(await coach.outlook(scope), { pending: true });
      assert.equal(await coach.pending({ ...scope, threadId: 'another' }), null);
      assert(coach.answer(scope, question.id, focus).matchesOriginal);
      const upcoming = await coach.outlook(scope);
      assert(upcoming && 'due' in upcoming && upcoming.upcoming[0]?.target === focus);
      await assert.rejects(coach.inspect(scope, exercise, true), /还没到复习时间/);
      const before = Date.now() - 2 * 86_400_000;
      raw.run('UPDATE coach_cloze SET issued_at=?, answered_at=? WHERE id=?', [before - 1, before, question.id]);
      const due = await coach.outlook(scope);
      assert(due && 'due' in due && due.due[0]?.target === focus);
      await assert.rejects(coach.inspect(scope, exercise, true), /未练过的原文/);
      const blocked = await coach.prepare(scope, due.due, []);
      assert(blocked.ok && blocked.value.kind === 'unavailable');
      const filtered = await coach.prepare(scope, [], [focus]);
      assert(filtered.ok && filtered.value.kind !== 'focus');
      if (original) raw.run('UPDATE learner_profiles SET target_language=? WHERE user_id=?', [original.target_language, home.userId]);
      else raw.run('DELETE FROM learner_profiles WHERE user_id=?', [home.userId]);
      raw.run("UPDATE textbook_sentences SET text='revised' WHERE document_id=?", [documentId]);
      const stale = await tool.execute({ action: 'cloze', language, documentId, quote, answer: focus }, context);
      assert(!stale.ok && stale.error.code === 'E_INVALID_INPUT');
      raw.run('DELETE FROM documents WHERE id=?', [documentId]);
      assert.equal(await coach.outlook(scope), null);
    }
    const pos = await drizzleRepo.saveReadingPosition(home.userId, filter.documentId, { page: 2 });
    assert(pos.ok);
    assert.deepEqual(await drizzleRepo.getReadingPosition(home.userId, filter.documentId), pos);
    const empty = await drizzleRepo.quizQuestions(home, 1);
    assert(!empty.ok && empty.error.code === 'E_CONTENT_EMPTY', JSON.stringify(empty));
    // Invalid JSON in a different chapter must not break this chapter or
    // silently become an empty buffer when that other chapter is requested.
    const db = drizzleRepo.getRawDb();
    db.run(`INSERT INTO textbook_knowledge(id,document_id,chapter_id,ord,kind,title,explanation,examples_json,source)
      VALUES('bad-example','parity','b',0,'GRAMMAR','broken','broken','[','TEXTBOOK')`);
    try {
      assert.deepEqual(await drizzleRepo.readTextbookChapter(home), { ok: true, value: actual.content });
      const api = base + '/api/documents/' + home.userId;
      const active = await fetch(api + '/textbook-pending/parity/active');
      assert.deepEqual(await active.json(), { active: false });
      const preview = await fetch(api + '/textbook-saved/parity/a');
      assert(preview.ok, await preview.clone().text());
      const saved = SavedTextbookContentSchema.parse(await preview.json());
      assert.deepEqual(saved.counts, actual.preview.counts);
      assert.equal(saved.learningContent?.articles[0]?.text, actual.content.articles[0]?.text);
      assert.equal((await fetch(api + '/textbook-saved/parity/missing')).status, 404);
      const inspect = await post(api + '/inspect-import', { filename: 'renamed.pdf', filePath: fixture });
      assert(inspect.ok, await inspect.clone().text());
      const checked = VerifiedTextbookInspectionSchema.parse(await inspect.json());
      assert.equal(checked.matchedDocument?.documentId, home.documentId);
      assert.equal(checked.matchedDocument?.readyLessonCount, 1);
      const { checkNewSmartSource } = await import('../src/modules/library/application/smart-outline.js');
      const duplicate = await checkNewSmartSource(drizzleRepo, home.userId, pdf);
      assert(!duplicate.ok && duplicate.error.code === 'E_SMART_EXISTING');
      const invalid = await drizzleRepo.readTextbookChapter({ ...home, chapterId: 'b' });
      assert(!invalid.ok && invalid.error.code === 'E_TEXTBOOK_READ');
    } finally { db.run("DELETE FROM textbook_knowledge WHERE id='bad-example'"); }
  } finally { reference.getRawDb().close(); }
}

// Exercise the registered tools through the private desktop pipe. Use the
// standalone engine as an independent reference for skill names and counters.
async function checkCoachRecords() {
  const { drizzleRepo, gatewayServer } = await import('../src/index.js');
  const { DrizzleLearnerRepository } = await import('../src/infrastructure/drizzle-learner-repository.js');
  const { LearningProgressTool } = await import('../src/modules/learning-progress/tools/learning-progress-tool.js');
  const userId = 'student_web_01';
  const db = drizzleRepo.getRawDb();
  const reference = new DrizzleLearnerRepository(':memory:');
  const legacy = new LearningProgressTool(reference);
  const context = { userId, sessionId: 'coach-records' };
  const invoke = (name: string, args: unknown, callId: string) =>
    gatewayServer.toolRegistry.execute(name, args, { ...context, callId });
  const write = (args: unknown, callId: string) => invoke('learning.progress', args, callId);
  const stats = (conn: typeof db, skill: string) => conn.query(
    'SELECT language,name,dimension,proficiency,total_attempts,correct_attempts,consecutive_errors,status FROM skill_metrics WHERE user_id=? AND skill_id=?'
  ).get(userId, skill);
  const receipts = () => db.query<{n:number}, []>('SELECT COUNT(*) AS n FROM coach_progress_receipts').get()!.n;
  const initial = receipts();
  try {
    for (const language of ['en','ja','ko'] as const) {
      assert((await drizzleRepo.updateLearnerProfile(userId, { targetLanguage: language })).ok);
      const skillId = (language === 'ja' ? 'jp' : language) + '.vocab.coach';
      const questionId = 'coach-' + language;
      for (const [index, isCorrect] of [false,false,true].entries()) {
        const event = { action: 'upsert_skill', skillId, skillName: index ? 'changed' : '词汇', isCorrect } as const;
        const key = questionId + index;
        const original = await legacy.execute(event, context);
        assert(original.ok);
        const [a,b] = await Promise.all([write(event, key), write(event, key)]);
        assert.deepEqual(a, original);
        assert.deepEqual(b, original);
        assert.deepEqual(stats(db,skillId), stats(reference.getRawDb(),skillId));
        const conflict = await write({ ...event, isCorrect: !isCorrect }, key);
        assert(!conflict.ok && conflict.error.code === 'E_PROGRESS_CONFLICT');
      }
      const event = { action: 'record_mistake', userAnswer: 'no',
        question: { id: questionId, type: 'FILL_IN_BLANK', prompt: 'choose', content: '题'.repeat(3100),
          explanation: 'example', correctAnswer: 'yes', testedSkillId: skillId, difficultyTier: 2 },
        grading: { questionId, isCorrect: false, score: 0, explanation: 'try again', correctAnswer: 'yes',
          userSubmission: 'no', mistakeRecorded: true } };
      const saved = await write(event, questionId + '-mistake');
      assert(saved.ok, JSON.stringify(saved));
      assert.deepEqual(await write(event, questionId + '-mistake'),saved);
      const expected = await drizzleRepo.getMistakes(userId, { language, resolved: false });
      assert(expected.ok);
      const current = expected.value.filter(item => item.questionId === questionId);
      assert.equal(current.length,1);
      const mistakeId = current[0]!.id;
      const list = await invoke('mistakes.list', { userId, resolved: false, limit: 50 }, questionId);
      assert(list.ok, JSON.stringify(list));
      assert.deepEqual(list.value, JSON.parse(JSON.stringify(expected.value.slice(0,50))));
      const mark = () => invoke('mistakes.resolve', { userId, mistakeId }, questionId + '-resolve');
      assert((await mark()).ok);
      assert((await mark()).ok);
      const done = await invoke('mistakes.list', { userId, language, resolved: true, limit: 50 }, questionId);
      assert(done.ok && Array.isArray(done.value) && done.value.some(item => item.id === mistakeId && item.consecutiveCorrect === 2));
      const attempt = { action: 'record_quiz_attempt', questionId, userAnswer: 'partial', testedSkillId: skillId, isCorrect: false, score: 0.25 };
      assert((await write(attempt, questionId + '-quiz')).ok);
      assert((await write(attempt, questionId + '-quiz')).ok);
      assert.deepEqual(db.query('SELECT language,score,time_spent_ms FROM quiz_attempts WHERE user_id=? AND question_id=?')
        .all(userId,questionId), [{ language, score: 0.25, time_spent_ms: 0 }]);
      assert.deepEqual(stats(db,skillId), stats(reference.getRawDb(),skillId));
    }
    assert.equal(receipts() - initial, 15);
    // Distinct approved calls with identical answers are separate practice.
    const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
    const sessionId = 'coach-receipts';
    const bridge = gatewayServer.sessionToolBridge;
    const { token } = bridge.create(userId, sessionId, [], { discoverTools: true, codeMode: 'off' });
    const http = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: req => bridge.handleRequest(token, req) });
    const client = new Client({ name: 'coach-receipts', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    let allowed = false;
    const release = gatewayServer.turnActions.bind(sessionId, 'coach-test',
      async name => allowed && (name === 'learning.progress' || name === 'flashcards.draft_propose'), () => assert.fail('no UI action'));
    try {
      await client.connect(new StreamableHTTPClientTransport(http.url));
      const args = { action: 'upsert_skill', skillId: 'ko.vocab.mcp', isCorrect: true };
      const practice = () => client.callTool({ name: 'tools.execute', arguments: { name: 'learning.progress', args } });
      const propose = () => client.callTool({ name: 'tools.execute', arguments: {
        name: 'flashcards.draft_propose', args: { drafts: [
          { language: 'ko', headword: '교실', source: 'agent', sourceRef: 'mcp-draft', meanings: ['教室'] },
        ] },
      } });
      const proposals = () => db.query("SELECT user_id, status FROM card_drafts WHERE source_ref='mcp-draft'").all();
      assert((await propose()).isError);
      assert.deepEqual(proposals(), []);
      assert((await practice()).isError);
      assert.equal(receipts() - initial, 15);
      allowed = true;
      assert(!(await propose()).isError);
      assert(!(await propose()).isError);
      assert.deepEqual(proposals(), [{ user_id: userId, status: 'pending' }]);
      assert(!(await practice()).isError);
      assert(!(await practice()).isError);
      assert.equal(receipts() - initial, 17);
      assert.deepEqual(db.query('SELECT total_attempts, correct_attempts FROM skill_metrics WHERE user_id=? AND skill_id=?')
        .get(userId,args.skillId), { total_attempts: 2, correct_attempts: 2 });
    } finally {
      release();
      await client.close();
      await bridge.revokeAndDrain(token);
      await http.stop(true);
    }
  } finally {
    reference.getRawDb().close();
  }
}

// Compare learning.plan over the native pipe and a standalone repository on
// the same committed fixture. No model, template save, or paper open is needed.
async function checkStudyPlans() {
  const { drizzleRepo } = await import('../src/index.js');
  const { DrizzleLearnerRepository } = await import('../src/infrastructure/drizzle-learner-repository.js');
  const { CompletePlanStepTool, LearningPlanTool } = await import('../src/transport/tools/learning-plan-tool.js');
  const { StudyTurns } = await import('../src/modules/library/application/study-turns.js');
  const { ToolRegistry } = await import('@lexdistill/tool-core');
  const { ok } = await import('@lexdistill/shared');
  const userId = 'student_web_01';
  const context = { userId, sessionId: 'study-plan-parity' };
  const db = drizzleRepo.getRawDb();
  const path = process.env.LEXDISTILL_DB;
  assert(path && drizzleRepo.studyBridge(userId));
  const local = new DrizzleLearnerRepository(path);
  const original = db.query<{target_language: string}, [string]>(
    'SELECT target_language FROM learner_profiles WHERE user_id=?').get(userId);
  const advice = async (repo: typeof local, language: 'en' | 'ja' | 'ko') => {
    const turns = new StudyTurns(repo.coachCloze, new ToolRegistry());
    const tool = new LearningPlanTool(repo, turns);
    const result = await turns.run(context, { language, threadId: 'study-plan', text: 'next', active: () => true,
      tutorActivity: () => [] }, async () => {
      const plan = await tool.execute({ action: 'next', language }, context);
      assert(plan.ok, JSON.stringify(plan));
      return ok(JSON.stringify(plan.value));
    });
    assert(result.ok, JSON.stringify(result));
    assert(result.value.includes('topicMemory') && !result.value.includes('private') && !result.value.includes('token'));
    const proposal = await tool.execute({ action: 'propose', language }, context);
    assert(proposal.ok && typeof proposal.value === 'object' && proposal.value && 'blocks' in proposal.value);
    return { plan: JSON.parse(result.value), blocks: proposal.value.blocks };
  };
  try {
    const nativeTool = new LearningPlanTool(drizzleRepo);
    const standalone = new LearningPlanTool(local);
    const runId = 'coach-in-progress';
    db.run(`INSERT INTO practice_plan_runs(id,user_id,language,blocks_json,started_at,created_at)
      VALUES(?,?,'en',?,'2026-08-20T01:00:00.000Z','2026-08-20T01:00:00.000Z')`,
      [runId,userId,JSON.stringify([{ id: 'b', kind: 'QUIZ', count: 4, gradingMode: 'AUTO_IMMEDIATE' }])]);
    const runs = await nativeTool.execute({ action: 'get_today_run', language: 'en' }, context);
    assert(runs.ok && Array.isArray(runs.value) && runs.value.some(r => r.id === runId));
    const date = '2026-08-21';
    const args = { action: 'get', language: 'en', date } as const;
    const expectedPlan = await local.getOrCreateDailyStudyPlan(userId, date, 'en', { preview: true });
    assert(expectedPlan.ok);
    const version = () => db.query('PRAGMA data_version').get();
    const before = version();
    const preview = await nativeTool.execute(args, context);
    assert(preview.ok, JSON.stringify(preview));
    const { DesktopDailyPlanSchema } = await import('@lexdistill/learner-core');
    // Legacy steps can carry explicit undefined fields which are absent on the wire.
    const wirePlan = (value: unknown) => DesktopDailyPlanSchema.parse(JSON.parse(JSON.stringify(value)));
    const draft = DesktopDailyPlanSchema.parse(preview.value);
    const { id, createdAt } = draft;
    assert.deepEqual(draft, wirePlan({ ...expectedPlan.value, id, createdAt }));
    assert.deepEqual(version(), before);
    const step = draft.steps.find(s => !s.courseUnitId && s.kind !== 'PRACTICE_PLAN' && !s.done);
    assert(step);
    const complete = new CompletePlanStepTool(drizzleRepo);
    const mark = (stepId: string) => complete.execute({ stepId, language: 'en', date }, context);
    const rejected = await mark('missing');
    assert(!rejected.ok && rejected.error.code === 'E_INVALID_INPUT');
    assert.deepEqual(version(), before);
    const saved = await mark(step.id);
    assert(saved.ok && saved.value.steps.some(s => s.id === step.id && s.done), JSON.stringify(saved));
    assert.deepEqual(await mark(step.id), saved);
    assert.deepEqual(await nativeTool.execute(args, context), saved);
    const reopened = await standalone.execute(args, context);
    assert(reopened.ok);
    assert.deepEqual(saved.value, wirePlan(reopened.value));
    db.run('DELETE FROM daily_study_plans WHERE user_id=? AND id=?', [userId,saved.value.id]);
    db.run('DELETE FROM practice_plan_runs WHERE user_id=? AND id=?', [userId,runId]);
    const templateId = 'coach-template';
    db.run(`INSERT INTO practice_plan_templates VALUES(?,?,'ja','Example',0,1,?,NULL,?,?)`, [templateId,userId,
      JSON.stringify([{ id: 'b', kind: 'QUIZ', count: 4, gradingMode: 'AUTO_IMMEDIATE' }]),
      '2026-12-01T00:00:00.000Z','2026-12-01T00:00:00.000Z']);
    for (const args of [{ action: 'list_templates' }, { action: 'list_templates', includeDisabled: true },
      { action: 'list_templates', language: 'en', includeDisabled: true },
      { action: 'get_template', templateId }, { action: 'get_template', templateId: 'missing' }] as const) {
      const templates = await nativeTool.execute(args, context);
      assert(templates.ok, JSON.stringify(templates));
      assert.deepEqual(templates, await standalone.execute(args, context));
    }
    db.run('DELETE FROM practice_plan_templates WHERE user_id=? AND id=?', [userId,templateId]);
    for (const language of ['en','ja','ko'] as const) {
      assert((await local.updateLearnerProfile(userId, { targetLanguage: language })).ok);
      const skillId = (language === 'ja' ? 'jp' : language) + '.study-fixture';
      const id = 'study-plan-' + language;
      db.run(`INSERT INTO skill_metrics(user_id,skill_id,language,dimension,name,proficiency,total_attempts,
        correct_attempts,consecutive_errors,status,last_practiced_at) VALUES (?,?,?,'GRAMMAR','Example',0.2,5,1,2,'NORMAL',?)`,
        [userId,skillId,language,'2026-12-01T12:00:00.000Z']);
      db.run(`INSERT INTO quiz_questions(id,user_id,language,type,category,prompt,content,correct_answer,explanation,
        tested_skill_id,difficulty,created_at,extras_json)
        VALUES(?,?,?,'MULTIPLE_CHOICE','unit','private','private','a','private',?,2,'2026-12-01','{"reading":{}}')`,
        [id,userId,language,skillId]);
      db.run(`INSERT INTO quiz_attempts(id,user_id,language,question_id,user_answer,is_correct,score,time_spent_ms,tested_skill_id,created_at)
        VALUES(?,?,?,?,'private',1,1,20,?,'2026-12-01T10:30:00.000Z')`, [id,userId,language,id,skillId]);
      const expected = await advice(local, language);
      const actual = await advice(drizzleRepo, language);
      assert.deepEqual(actual, expected);
      assert(JSON.stringify(actual.plan).includes(skillId) && JSON.stringify(actual.plan).includes('READING'));
      const wrong = await new LearningPlanTool(drizzleRepo).execute({ action: 'next', language: language === 'en' ? 'ko' : 'en' }, context);
      assert(!wrong.ok && wrong.error.code === 'E_ANALYSIS_SCOPE');
      db.run('DELETE FROM quiz_attempts WHERE id=?', [id]);
      db.run('DELETE FROM quiz_questions WHERE id=?', [id]);
      db.run('DELETE FROM skill_metrics WHERE user_id=? AND skill_id=?', [userId,skillId]);
    }
  } finally {
    if (original) db.run('UPDATE learner_profiles SET target_language=? WHERE user_id=?', [original.target_language,userId]);
    else db.run('DELETE FROM learner_profiles WHERE user_id=?', [userId]);
    local.getRawDb().close();
  }
}

async function checkChapters() {
  const userId = 'student_web_01';
  const pending = base + '/api/documents/' + userId + '/textbook-pending/';
  const request = { userId, documentId: 'current', taskId: 'current', chapterId: 'one', attemptId: 'try1' };
  if (source) {
    const { drizzleRepo } = await import('../src/index.js');
    assert(drizzleRepo.nativeChapter && drizzleRepo.nativeCheckpoints && drizzleRepo.nativeTextbooks);
    await checkCheckpointParity();
    await checkLessonParity();
    assert((await drizzleRepo.transitionChapterRequest(request, { state: 'settled' })).ok);
    const stale = await drizzleRepo.transitionChapterRequest(request, { state: 'pending', maxAttempts: 2 });
    assert(!stale.ok && stale.error.code === 'E_CHAPTER_STALE');
    request.attemptId = 'try2';
    assert((await drizzleRepo.transitionChapterRequest(request, { state: 'pending', maxAttempts: 2 })).ok);

    // Use the real scheduler, staging and lesson transaction with a controlled model.
    const { harnessInjection } = await import('../src/modules/library/__tests__/agentpool-pipeline-harness.js');
    const { submitRequired } = await import('../src/modules/library/__tests__/textbook-pipeline-fixtures.js');
    const harness = harnessInjection(drizzleRepo, new Map([['lesson', async scope => {
      await submitRequired((raw, kind) => scope.submission.execute(kind, raw, kind));
    }]]));
    const plan = {
      ...harness.extra, userId, documentId: 'pipe-lesson', title: 'Learning', poolSize: 1, modelRetries: 0,
      tocEntries: [{ id: 'lesson', title: 'School', level: 'lesson' as const, startPage: 1 }],
      lessonJobs: [{ lessonId: 'lesson', text: '学校へ行く。' }],
    };
    const db = drizzleRepo.getRawDb();
    db.run(`CREATE TRIGGER block_dispatch BEFORE UPDATE ON textbook_chapter_requests
      WHEN new.document_id='pipe-lesson' AND new.state='pending' BEGIN SELECT RAISE(ABORT,'blocked'); END`);
    try {
      const failed = await drizzleRepo.executeTextbookPipeline(plan);
      assert(failed.ok && failed.value.failedLessons === 1, JSON.stringify(failed));
      assert.equal(harness.driver.asks.length, 0);
      assert.deepEqual(db.query("SELECT state,attempts FROM textbook_chapter_requests WHERE document_id='pipe-lesson'").get(),
        { state: 'prepared', attempts: 0 });
    } finally { db.run('DROP TRIGGER block_dispatch'); }
    const result = await drizzleRepo.executeTextbookPipeline(plan);
    assert(result.ok && result.value.allLessonsReady, JSON.stringify(result));
    assert.equal(harness.driver.asks.length, 1);
    assert.deepEqual(db.query("SELECT state,attempts FROM textbook_chapter_requests WHERE document_id='pipe-lesson'").get(),
      { state: 'committed', attempts: 1 });

    const questions = await drizzleRepo.quizQuestions({ userId, documentId: 'pipe-lesson', chapterId: 'lesson' }, 1);
    assert(questions.ok && questions.value.questions[0]?.correctAnswer === 'へ', JSON.stringify(questions));
    const forced = { ...plan, documentId: 'pipe-recover', forceOverwrite: true };
    db.run(`CREATE TRIGGER block_final BEFORE UPDATE ON document_imports
      WHEN new.document_id='pipe-recover' AND new.status='done' BEGIN SELECT RAISE(ABORT,'blocked'); END`);
    try {
      const interrupted = await drizzleRepo.executeTextbookPipeline(forced);
      assert(!interrupted.ok && interrupted.error.code === 'E_CHAPTER_WRITE', JSON.stringify(interrupted));
      assert.deepEqual(db.query("SELECT status FROM document_imports WHERE document_id='pipe-recover'").all(),
        [{ status: 'processing' }]);
    } finally { db.run('DROP TRIGGER block_final'); }
    const resumed = await drizzleRepo.executeTextbookPipeline(forced);
    assert(resumed.ok && resumed.value.allLessonsReady, JSON.stringify(resumed));
    assert.equal(harness.driver.asks.length, 2);
    assert.deepEqual(db.query("SELECT id,status,lessons FROM document_imports WHERE document_id='pipe-recover'").all(),
      [{ id: resumed.value.task.id, status: 'done', lessons: 1 }]);

    // Lose an acknowledgement only after Rust has really committed the chapter.
    const write = drizzleRepo.nativeLesson;
    assert(write);
    const { BusinessError, err } = await import('@lexdistill/shared');
    const lost = { ...forced, documentId: 'pipe-lost' };
    drizzleRepo.nativeLesson = async (scope, changes) => {
      const committed = await write(scope, changes);
      assert(committed.ok, JSON.stringify(committed));
      return err(new BusinessError('E_LESSON_UNCONFIRMED', '回执中断', 'DATABASE'));
    };
    try {
      const failed = await drizzleRepo.executeTextbookPipeline(lost);
      assert(!failed.ok && failed.error.code === 'E_LESSON_UNCONFIRMED', JSON.stringify(failed));
      assert.deepEqual(db.query("SELECT status FROM document_imports WHERE document_id='pipe-lost'").all(),
        [{ status: 'processing' }]);
    } finally { drizzleRepo.nativeLesson = write; }
    const recovered = await drizzleRepo.executeTextbookPipeline(lost);
    assert(recovered.ok && recovered.value.allLessonsReady, JSON.stringify(recovered));
    assert.equal(harness.driver.asks.length, 3);
    assert.deepEqual(db.query("SELECT attempts,state FROM textbook_chapter_requests WHERE document_id='pipe-lost'").all(),
      [{ attempts: 1, state: 'committed' }]);

    // Fail one real SQLite write after content insertion. The same buffered
    // submission must be used for storage retry without a second model call.
    let writes = 0;
    db.run(`CREATE TRIGGER block_assets BEFORE UPDATE OF chapters_json ON documents
      WHEN new.id='pipe-retry' AND json_extract(new.chapters_json,'$[0].status')='ready'
      BEGIN SELECT RAISE(ABORT,'storage busy'); END`);
    drizzleRepo.nativeLesson = async (scope, changes) => {
      const saved = await write(scope, changes);
      if (++writes === 1) {
        assert(!saved.ok && saved.error.code === 'E_LESSON_ROLLBACK');
        assert.deepEqual(db.query("SELECT state FROM textbook_chapter_requests WHERE document_id='pipe-retry'").get(),
          { state: 'pending' });
        assert.deepEqual(db.query("SELECT id FROM textbook_vocabulary WHERE document_id='pipe-retry'").all(), []);
        db.run('DROP TRIGGER block_assets');
      }
      return saved;
    };
    try {
      const retried = await drizzleRepo.executeTextbookPipeline({ ...plan, storageRetries: 1, documentId: 'pipe-retry' });
      assert(retried.ok && retried.value.allLessonsReady, JSON.stringify(retried));
      assert.equal(writes, 2);
      assert.equal(harness.driver.asks.length, 4);
    } finally {
      drizzleRepo.nativeLesson = write;
      db.run('DROP TRIGGER IF EXISTS block_assets');
    }
    // A read error before dispatch cannot spend an attempt. A lost summary
    // after a commit must let force-overwrite resume the same task.
    const reads = drizzleRepo.nativeTextbooks;
    assert(reads);
    for (const phase of ['opening', 'chapter', 'final', 'missing'] as const) {
      const documentId = 'pipe-read-' + phase;
      const input = { ...forced, documentId };
      const before: number = harness.driver.asks.length;
      const failure = () => err(new BusinessError('E_TEXTBOOK_READ', '读取中断', 'DATABASE'));
      let summaries = 0;
      let chapters = 0;
      drizzleRepo.nativeTextbooks = {
        ...reads,
        async getTextbookAssetStats(id, user) {
          const stats = await reads.getTextbookAssetStats(id, user);
          summaries++;
          if (phase === 'missing' && stats.ok) return { ok: true, value: { ...stats.value, lessons: 0, lessonDetails: [] } };
          if (phase === 'opening' || (phase === 'final' && summaries === 2)) return failure();
          return stats;
        },
        async readTextbookChapter(scope) {
          chapters++;
          return phase === 'chapter' ? failure() : reads.readTextbookChapter(scope);
        },
      };
      try {
        const stopped = await drizzleRepo.executeTextbookPipeline(input);
        assert(!stopped.ok && stopped.error.code === 'E_TEXTBOOK_READ', JSON.stringify(stopped));
        assert.equal(chapters, phase === 'chapter' || phase === 'final' ? 1 : 0);
        assert.equal(harness.driver.asks.length, before + Number(phase === 'final'));
        assert.deepEqual(db.query('SELECT state,attempts FROM textbook_chapter_requests WHERE document_id=?').all(documentId),
          [phase === 'final' ? { state: 'committed', attempts: 1 } : { state: 'prepared', attempts: 0 }]);
        assert.deepEqual(db.query('SELECT status FROM document_imports WHERE document_id=?').all(documentId), [{ status: 'processing' }]);
      } finally { drizzleRepo.nativeTextbooks = reads; }
      const again = await drizzleRepo.executeTextbookPipeline(input);
      assert(again.ok && again.value.allLessonsReady, JSON.stringify(again));
      assert.equal(harness.driver.asks.length, before + 1);
      assert.deepEqual(db.query('SELECT id,status FROM document_imports WHERE document_id=?').all(documentId),
        [{ id: again.value.task.id, status: 'done' }]);
    }

    // Force a real replacement on a previously saved chapter. Its old rows
    // must be visible before the first model tool, and loaded only once.
    let preloads = 0;
    drizzleRepo.nativeTextbooks = {
      ...reads,
      async readTextbookChapter(scope) {
        const stored = await reads.readTextbookChapter(scope);
        assert(stored.ok && stored.value.vocabulary[0]?.word === '学校', JSON.stringify(stored));
        preloads++;
        return stored;
      },
    };
    try {
      const replaced = await drizzleRepo.executeTextbookPipeline({
        ...plan, forceOverwrite: true,
        async onChapterScope(scope, job, attempt) {
          assert.equal(preloads, 1);
          await harness.extra.onChapterScope(scope, job, attempt);
        },
      });
      assert(replaced.ok && replaced.value.allLessonsReady, JSON.stringify(replaced));
      assert.equal(preloads, 1);
      const stats = await reads.getTextbookAssetStats(plan.documentId, userId);
      assert(stats.ok && stats.value.vocab === 1 && stats.value.grammar === 1 && stats.value.exercises === 1);
    } finally { drizzleRepo.nativeTextbooks = reads; }
  }
  // Exercise the compiled sidecar too. Both paths must stop before any model dispatch.
  const endpoint = base + '/api/documents/' + userId + '/execute-textbook-pipeline';
  const book = { language: 'en', title: 'Lesson', tocEntries: [
    { id: 'one', title: 'Unit 1', level: 'lesson', startPage: 1, endPage: 2 },
    ...Array.from({ length: 125 }, (_, i) => ({ id: 's-' + i, parentId: 'one',
      title: 'Section ' + i, level: 'section', startPage: 2 })),
  ], lessonJobs: [{ lessonId: 'one', text: 'School' }] };
  assert.equal((await fetch(pending + 'absent/active')).status, 404);
  assert.deepEqual(await (await fetch(pending + 'current/active')).json(), { active: false });
  const position = await fetch(base + '/api/documents/' + userId + '/ready-book/position');
  assert(position.ok);
  const storedPosition = (await position.json() as { position: { locator: unknown } | null }).position;
  assert.deepEqual(storedPosition?.locator ?? null, source ? { page: 2 } : null);
  const quizUrl = base + '/api/textbook-quiz/' + userId;
  const unready = await post(quizUrl, { documentId: 'current', lessonId: 'one' });
  assert.equal(unready.status, 422);
  assert.match(await unready.text(), /E_CHAPTER_STALE/);
  const shared = await post(quizUrl, { documentId: 'foreign', lessonId: 'one' });
  assert.equal(shared.status, 422);
  assert.match(await shared.text(), /E_CONTENT_EMPTY/);
  const denied = await post(quizUrl, { documentId: 'private-book', lessonId: 'one' });
  assert.equal(denied.status, 404);
  assert.match(await denied.text(), /E_NOT_FOUND/);
  const savedPath = base + '/api/documents/' + userId + '/textbook-saved/';
  const stored = SavedTextbookContentSchema.parse(await (await fetch(savedPath + 'ready-book/one')).json());
  assert.equal(stored.title, 'Unit 1');
  assert.equal(stored.counts?.lines, 0);
  const legacy = SavedTextbookContentSchema.parse(await (await fetch(savedPath + 'legacy/child')).json());
  assert.equal(legacy.counts, null);
  assert.deepEqual(legacy.directory.map(row => row.id), ['unit', 'child']);
  assert.equal((await fetch(savedPath + 'foreign/one')).status, 404);
  assert.equal((await fetch(pending + 'foreign/active')).status, 404);
  const blocked = await post(endpoint, { ...book, documentId: 'current', forceOverwrite: true });
  assert(!blocked.ok);
  assert.match(await blocked.text(), /E_CHAPTER_PENDING|待确认/);
  const skipped = await post(endpoint, { ...book, documentId: 'ready-book' });
  const receipt = await skipped.text();
  assert(skipped.ok, receipt);
  const { task, allLessonsReady } = JSON.parse(receipt);
  assert(allLessonsReady && task.status === 'done' && task.lessons === 1, receipt);
  assert.match(task.id, /^import_[a-f0-9-]{36}$/);
  const body = { taskId: 'current', chapterId: 'one', attemptId: request.attemptId, acceptDuplicateCost: true };
  const waiting = await (await fetch(pending + 'current')).json();
  assert.equal(waiting.requests.length, 1);
  assert.equal(waiting.requests[0].attemptId, request.attemptId);
  assert.equal(waiting.requests[0].taskId, 'current');
  assert.equal(waiting.requests[0].chapterId, 'one');
  assert.equal((await fetch(pending + 'absent')).status, 404);
  // The native writer checks the task status as well as the unresolved attempt.
  assert(!(await post(pending + 'finished/abandon', { ...body, taskId: 'finished', attemptId: 'try1' })).ok);
  assert(!(await post(pending + 'current/abandon', { ...body, acceptDuplicateCost: false })).ok);
  const accepted = await post(pending + 'current/abandon', body);
  assert(accepted.ok, await accepted.text());
  assert(!(await post(pending + 'current/abandon', body)).ok);
  assert.deepEqual(await (await fetch(pending + 'current')).json(), { requests: [], active: false });
}

async function check() {
  for (let i = 0; i < 150; ++i) {
    if (await fetch(base + '/api/health', { signal: AbortSignal.timeout(500) }).then(r => r.ok, () => false)) break;
    await Bun.sleep(100);
  }
  const card = { id: '学习卡', userId, type: 'VOCABULARY', language: 'ja', front: '猫', back: '猫咪', tags: [] };
  assert.equal((await post(url, card)).status, 200);
  const get = async () => FlashcardSchema.array().parse(await (await fetch(url + '?lang=ja')).json())[0]!;
  const first = await get();
  const path = url + '/' + encodeURIComponent(card.id) + '/review';
  const input = { rating: 'GOOD', expectedDueAt: first.fsrs.dueAt };
  assert.equal((await post(path, { rating: 'GOOD' })).ok, false);
  const response = await post(path, input);
  assert(response.ok, JSON.stringify(await response.json()));
  assert.equal((await post(path, input)).ok, false);
  const second = await get();
  assert.equal(second.fsrs.reps, 1);
  assert.equal(second.fsrs.learningSteps, 1);
  if (source) {
    const { gatewayServer } = await import('../src/index.js');
    const grade = () => gatewayServer.toolRegistry.execute('flashcards.review',
      { ...input, cardId: card.id, expectedDueAt: second.fsrs.dueAt }, { userId, sessionId: 'fixture' });
    assert((await grade()).ok);
    assert(!(await grade()).ok);
  } else {
    assert((await post(path, { ...input, expectedDueAt: second.fsrs.dueAt })).ok);
  }
  assert.equal((await get()).fsrs.reps, 2);
}
try {
  await check();
  await checkChapters();
  await checkDictionaryHttp(base);
  await checkVocabularyHttp(base);
  await checkCurriculumHttp(base);
  await checkContentHttp(base);
  await checkAgentHttp(base);
  await checkGenerationHttp(base,source);
  await checkPipeline(base,source);
  if (!source) {
    await checkCardHttp(base);
    await checkPracticeHttp(base);
  }
  if (source) {
    await checkStudyPlans();
    await checkCoachRecords();
    await checkCardTools();
    await checkDictionaryTools(base);
    await checkVocabularyTools(base);
    await checkCardHttp(base);
    await checkPracticeHttp(base);
    await checkDesktopAnalysis();
    await checkAgentSdk(base);
    await checkAssessmentPreviews(base);
    await checkDesktopGrading();
    await checkDesktopDirectory();
    await checkDesktopPrinted();
    process.exit(0);
  }
} catch (err) {
  console.error(err);
  process.exit(1);
}
