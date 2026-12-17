import type { McpChapterScope } from '../mcp/textbook-mcp-scope.js';
import type { TextbookContentKind } from '@lexdistill/document-model';
import type { BusinessError, Result } from '@lexdistill/shared';
import { PDFDocument } from 'pdf-lib';

export async function submitSmokePage(scope: McpChapterScope, page: 1 | 2) {
  const [word, meaning, title, text, prompt] = page === 1
    ? ['わたし', 'I', 'N は N です', 'わたしはアキです', 'あなたは学生ですか']
    : ['これ', 'this', 'これ は N です', 'これは本ですか', 'それは何ですか'];
  const calls = {
    vocabulary: { items: [{ word, meaning, level: 'N5' }] },
    grammar: { items: [{ title, explanation: '名词句' }] },
    articles: { items: [{ text }] },
    exercises: { items: [{ type: 'SHORT_ANSWER', prompt, gradingNotes: '回答应与问题对应', difficultyTier: 1, difficultyReason: '短答' }] },
  };
  const groups = Object.keys(calls).map((kind, i) => ({ page, kind, count: 1, anchors: [[word, title, text, prompt][i]] }));
  const plan = await scope.submission.execute('inventory', { groups }, 'inventory');
  if (!plan.ok) throw plan.error;
  for (const kind of Object.keys(calls) as Array<keyof typeof calls>) {
    const result = await scope.submission.execute(kind, calls[kind], kind);
    if (!result.ok) throw result.error;
  }
}

export async function fixturePdf(pageCount: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < pageCount; index++) pdf.addPage();
  return pdf.save();
}

export const requiredContent = {
  grammar: { items: [{ title: '方向表达', explanation: 'へ表示方向。', examples: [{ text: '学校へ行く。' }] }] },
  vocabulary: { items: [{ word: '学校', reading: 'がっこう', meaning: '学校', level: 'N5' }] },
  exercises: { items: [{ type: 'CHOICE', prompt: '方向助词？', options: ['へ', 'を'], answer: 'へ', explanation: '助词へ标记移动方向。', difficultyTier: 1, difficultyReason: '单一助词识别' }] },
};
export async function submitRequired(submit: (raw: unknown, kind: TextbookContentKind) => Promise<Result<unknown, BusinessError>>, already: readonly TextbookContentKind[] = []) {
  for (const kind of Object.keys(requiredContent) as Array<keyof typeof requiredContent>) {
    if (already.includes(kind)) continue;
    const result = await submit(requiredContent[kind], kind); if (!result.ok) throw result.error;
  }
}
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
