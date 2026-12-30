import { describe, expect, it } from 'bun:test';
import { studyCardFromRow, studyCardToSourceEntry, buildReviewCardDoc } from '../review-card.js';
import type { StudyCardItem } from '../../models/learning.js';

const CARD: StudyCardItem = {
  id: 'c1',
  type: 'VOCAB',
  frontWord: '食べる',
  reading: 'たべる',
  tag: '生词',
  pos: '动词',
  backMeaning: '吃',
  exampleJp: 'ご飯を食べる。',
  exampleHighlight: '',
  exampleZh: '吃饭。',
  stability: 2,
  reps: 3,
};

describe('studyCardToSourceEntry', () => {
  it('字段映射完整；空释义回退词面', () => {
    const entry = studyCardToSourceEntry(CARD);
    expect(entry.headword).toBe('食べる');
    expect(entry.reading).toBe('たべる');
    expect(entry.meanings).toEqual(['吃']);
    expect(entry.sentence).toBe('ご飯を食べる。');
    expect(entry.partOfSpeech).toBe('动词');
    expect(entry.tags).toEqual(['生词', '动词']);
    const empty = studyCardToSourceEntry({ ...CARD, backMeaning: '  ' });
    expect(empty.meanings).toEqual(['食べる']);
    const noReading = studyCardToSourceEntry({ ...CARD, reading: '', exampleJp: '' });
    expect(noReading.reading).toBeUndefined();
    expect(noReading.sentence).toBeUndefined();
  });
});

describe('buildReviewCardDoc', () => {
  it('CSS 与正文组装进沙箱文档', () => {
    const doc = buildReviewCardDoc('.card{}', '<div>x</div>');
    expect(doc).toContain('<style>.card{}</style>');
    expect(doc).toContain('<div class="card"><div>x</div></div>');
    expect(doc.startsWith('<!doctype html>')).toBe(true);
  });
});

describe('studyCardFromRow', () => {
  it('保留调度快照、来源和第一条例句', () => {
    const fsrs = {
      state: 'RELEARNING', reps: 3, stability: 0, difficulty: 0, lapses: 1,
      lastReviewedAt: '2026-12-29T00:00:00Z', dueAt: '2026-12-30T00:00:00Z',
    };
    expect(studyCardFromRow({
      id: 'c1', front: '食べる', back: '吃', phonetic: 'たべる', type: 'CONFUSION_PAIR',
      fsrs, tags: ['生词'], sourceEntryId: 'entry', vocabularyId: 'vocab',
      examples: [{ text: 'ご飯を食べる。', translation: '吃饭。' }],
    })).toMatchObject({
      ...fsrs, type: 'CONFUSION', frontWord: '食べる', backMeaning: '吃', tag: '生词',
      sourceEntryId: 'entry', vocabularyId: 'vocab', exampleJp: 'ご飯を食べる。', exampleZh: '吃饭。',
    });
  });

  it('旧卡缺字段或带空例句时仍能显示', () => {
    expect(studyCardFromRow({ front: 'water', examples: [null], tags: [], fsrs: null }))
      .toMatchObject({ frontWord: 'water', state: 'NEW', reps: 0, tag: '核心词汇', exampleJp: '' });
  });
});
