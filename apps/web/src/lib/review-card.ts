import { rowStr, rowNum } from './row-fields.js';
import type { StudyCardItem } from '../models/learning.js';
import type { CardSourceEntry } from '@lexdistill/flashcards/render';

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function studyCardFromRow(c: Record<string, unknown>): StudyCardItem {
  const fsrs = isRow(c.fsrs) ? c.fsrs : {};
  const first = Array.isArray(c.examples) ? c.examples[0] : undefined;
  const example = isRow(first) ? first : {};
  const fsrsState = rowStr(fsrs, 'state');
  return {
    id: rowStr(c, 'id'),
    type: c.type === 'GRAMMAR'
      ? 'GRAMMAR'
      : c.type === 'CONFUSION_PAIR'
        ? 'CONFUSION'
        : c.type === 'SENTENCE'
          ? 'SENTENCE'
          : 'VOCAB',
    frontWord: rowStr(c, 'front'),
    reading: rowStr(c, 'phonetic'),
    tag: Array.isArray(c.tags) && typeof c.tags[0] === 'string' && c.tags[0] ? c.tags[0] : '核心词汇',
    pos: rowStr(c, 'partOfSpeech', '词汇'),
    backMeaning: rowStr(c, 'back'),
    exampleJp: rowStr(example, 'text'),
    exampleHighlight: rowStr(c, 'exampleHighlight') || rowStr(c, 'front'),
    exampleZh: rowStr(example, 'translation'),
    stability: rowNum(fsrs, 'stability', 1.0),
    reps: rowNum(fsrs, 'reps', 0),
    difficulty: rowNum(fsrs, 'difficulty', 5.0),
    lapses: rowNum(fsrs, 'lapses', 0),
    state:
      fsrsState === 'LEARNING' ||
      fsrsState === 'REVIEW' ||
      fsrsState === 'RELEARNING'
        ? fsrsState
        : 'NEW',
    ...(rowStr(fsrs, 'lastReviewedAt')
      ? { lastReviewedAt: rowStr(fsrs, 'lastReviewedAt') }
      : {}),
    ...(rowStr(fsrs, 'dueAt') ? { dueAt: rowStr(fsrs, 'dueAt') } : {}),
    ...(rowStr(c, 'studiedAt') ? { studiedAt: rowStr(c, 'studiedAt') } : {}),
    ...(rowStr(c, 'sourceEntryId') ? { sourceEntryId: rowStr(c, 'sourceEntryId') } : {}),
    ...(rowStr(c, 'vocabularyId') ? { vocabularyId: rowStr(c, 'vocabularyId') } : {}),
  };
}

/**
 * 复习卡 → 模板条目映射（纯函数，可单测）。
 * 复习页只换“内容区”渲染为模板 HTML，外层徽标/TTS/评分 chrome 不动；
 * 模板 HTML 经沙箱 iframe 呈现，不在此做清洗（iframe sandbox 即边界）。
 */
export function studyCardToSourceEntry(card: StudyCardItem): CardSourceEntry {
  const meanings = card.backMeaning.trim() ? [card.backMeaning.trim()] : [card.frontWord];
  const entry: CardSourceEntry = {
    headword: card.frontWord,
    meanings,
    tags: [card.tag, card.pos].map((t) => t.trim()).filter((t) => t.length > 0),
  };
  if (card.reading.trim()) entry.reading = card.reading.trim();
  if (card.pos.trim()) entry.partOfSpeech = card.pos.trim();
  if (card.exampleJp.trim()) entry.sentence = card.exampleJp.trim();
  return entry;
}

/** 模板正/背面 + CSS 组装为沙箱预览文档（与工作台预览同结构）。 */
export function buildReviewCardDoc(css: string, bodyHtml: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0"><div class="card">${bodyHtml}</div></body></html>`;
}
