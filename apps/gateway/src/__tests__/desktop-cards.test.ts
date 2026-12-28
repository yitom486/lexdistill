import { expect, test } from 'bun:test';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { desktopReviewPipe } from '../bootstrap/desktop-review.js';
import {
  FlashcardsDraftProposeTool,
  FlashcardsDraftsListTool,
  FlashcardsDraftAcceptTool,
  FlashcardsDraftDismissTool,
} from '../modules/flashcards/tools/flashcards-draft-tools.js';
import { FlashcardsDueTool } from '../modules/flashcards/tools/flashcards-due-tool.js';
import { FlashcardsCollectTool } from '../modules/flashcards/tools/flashcards-collect-tool.js';

const userId = 'student_web_01';
const context = { userId, sessionId: 'cards' };
const sentence = {
  language: 'ja',
  headword: '駅です。'.repeat(24),
  kind: 'sentence',
  cardType: 'GRAMMAR',
  meanings: ['是车站'],
  source: 'agent',
} as const;

test('proposing a long sentence preserves its kind and explicit card type', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  try {
    const tool = new FlashcardsDraftProposeTool(repo);
    const result = await tool.execute(tool.schema.parse({ userId, drafts: [sentence] }), context);
    expect(result.ok && result.value[0]).toMatchObject(sentence);
  } finally {
    repo.getRawDb().close();
  }
});

test('card tools check the session owner before accessing any repository', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  try {
    const request = {
      userId: 'other',
      draftId: 'x',
      entryId: 'x',
      drafts: [{ ...sentence, meanings: ['车站'] }],
    };
    for (const tool of [
      new FlashcardsDueTool(repo),
      new FlashcardsCollectTool(repo),
      new FlashcardsDraftProposeTool(repo),
      new FlashcardsDraftsListTool(repo),
      new FlashcardsDraftAcceptTool(repo),
      new FlashcardsDraftDismissTool(repo),
    ]) {
      const result = await tool.execute(request, context);
      expect(!result.ok && result.error.code).toBe('E_TOOL_INPUT');
    }
    expect(repo.getRawDb().query('SELECT id FROM card_drafts').all()).toEqual([]);
  } finally {
    repo.getRawDb().close();
  }
});

test('desktop cards reject mismatched receipts and never repeat an uncertain commit via SQLite', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const sent: string[] = [];
  const pipe = desktopReviewPipe('c'.repeat(32), (line) => sent.push(line));
  const draft = { ...sentence, userId, meanings: ['车站'] };
  try {
    const seed = await repo.proposeCardDrafts([draft]);
    if (!seed.ok) throw seed.error;
    const row = seed.value[0]!;
    repo.nativeCards = pipe.cards;
    const reply = (data: object) => {
      const line = sent.at(-1)!;
      const request = JSON.parse(line.slice(line.indexOf('{')));
      pipe.receive(
        '@review ' + JSON.stringify({ id: request.id, study: { operation: 'studyCards', userId, ...data } })
      );
    };
    const other = await repo.listCardDrafts('else', 'ja');
    expect(other).toEqual({ ok: true, value: [] });
    expect(sent).toHaveLength(0);
    const list = repo.listCardDrafts(userId, 'ja');
    expect(sent).toHaveLength(1);
    reply({
      action: 'drafts',
      language: 'ja',
      status: 'pending',
      limit: 50,
      drafts: [{ ...row, userId: 'else' }],
    });
    expect((await list).ok).toBeFalse();
    const count = repo.countDueCards(userId, 'ja');
    reply({ action: 'count', language: 'en', total: 1 });
    expect((await count).ok).toBeFalse();
    const mixed = await repo.proposeCardDrafts([{ ...draft, userId: 'else' }, draft]);
    expect(mixed.ok).toBeFalse();
    expect(sent).toHaveLength(2);
    const due = repo.getDueCards(userId, 1, { language: 'ja', dueOnly: true });
    reply({
      action: 'list',
      language: 'ja',
      dueOnly: true,
      limit: 1,
      asOf: '2026-01-01T00:00:00.000Z',
      cards: [
        {
          id: 'future',
          userId,
          language: 'ja',
          front: '夕方',
          back: '傍晚',
          type: 'VOCABULARY',
          tags: [],
          fsrs: {
            state: 'NEW',
            dueAt: '2026-02-01T00:00:00.000Z',
            stability: 0,
            difficulty: 0,
            reps: 0,
            lapses: 0,
          },
        },
      ],
    });
    expect((await due).ok).toBeFalse();
    const preview = repo.previewCardFormat({ formatId: 'wanted', entry: { headword: 'a', meanings: ['b'] } });
    reply({
      action: 'preview',
      preview: {
        format: {
          id: 'another',
          name: 'demo',
          entryType: 'term',
          fields: { Word: '{expression}' },
          frontTemplate: '{{Word}}',
          backTemplate: '{{Word}}',
          css: '',
          templateVersion: 1,
          userModified: true,
        },
        rendered: { fields: { Word: 'a' }, frontHtml: 'a', backHtml: 'a' },
        issues: [],
      },
    });
    expect((await preview).ok).toBeFalse();
    const invalid = repo.acceptCardDraft(userId, row.id);
    reply({ action: 'change', draft: { ...row, status: 'accepted' } });
    expect((await invalid).ok).toBeFalse();
    const pending = repo.proposeCardDrafts([{ ...draft, meanings: ['词'.repeat(3200)] }]);
    expect(sent.at(-1)!.length).toBeGreaterThan(3200);
    pipe.close();
    const uncertain = await pending;
    expect(!uncertain.ok && uncertain.error.code).toBe('E_CARD_UNCONFIRMED');
    expect((await repo.acceptCardDraft(userId, row.id)).ok).toBeFalse();
    expect(repo.getRawDb().query('SELECT status FROM card_drafts').all()).toEqual([{ status: 'pending' }]);
  } finally {
    pipe.close();
    repo.getRawDb().close();
  }
});
