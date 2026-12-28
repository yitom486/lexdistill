import { z } from 'zod';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { LanguageCodeSchema, type TextbookAST } from './textbook.js';
import { ChapterManifestSchema, StringListSchema, TextbookExampleSchema, TextbookLearningContentSchema } from './textbook-learning-content.js';
import { ExerciseTypeSchema } from './lesson-content.js';
import { PrintedKeySchema } from './printed-answer.js';
import { planTextbookTasks } from './textbook-tasks.js';

const text = z.string();
const nullable = text.nullable();
const item = z.object({ id: text, chapterId: text, source: text });

/** Only fields needed to render a book. Session IDs and private dictionary notes stay in storage. */
export const TextbookRowsSchema = z.object({
  id: text, title: text, language: text, sourceFingerprint: nullable, chapters: ChapterManifestSchema,
  vocabulary: z.array(z.object({
    local: item.extend({ meaning: text, partOfSpeech: nullable, pitch: nullable, explanation: nullable,
      usageNotes: nullable, contextNote: nullable, examplesJson: text }),
    global: z.object({ id: text, word: text, reading: text, jlptLevel: nullable }),
  })),
  grammar: z.array(item.extend({ kind: text, title: text, explanation: text, connection: nullable,
    aiExplanation: nullable, examplesJson: text })),
  articles: z.array(item.extend({ title: nullable, text, translation: nullable })),
  sentences: z.array(item.extend({ text, translation: nullable, explanation: nullable, speaker: nullable })),
  exercises: z.array(item.extend({ type: text, prompt: text, optionsJson: nullable, leftJson: nullable,
    rightJson: nullable, answerJson: nullable, difficultyTier: z.number().nullable(), difficultyReason: nullable,
    explanation: nullable, gradingNotes: nullable, printedKeyJson: nullable })),
  materials: z.array(z.object({ chapterId: text, text })),
});

export function printedAnswerState(row: {
  type:string; source:string; printedKeyJson:string | null; answerJson:string | null;
}, fingerprint:string | null) {
  if (!fingerprint || row.type !== 'FILL_BLANK' || row.source !== 'TEXTBOOK') return {};
  if (!row.printedKeyJson) return { printedKey:null };
  const key = PrintedKeySchema.parse(JSON.parse(row.printedKeyJson));
  const original: unknown = JSON.parse(row.answerJson ?? 'null');
  if (key.fingerprint !== fingerprint || key.slots.length !== (Array.isArray(original) ? original.length : 1)) {
    throw new BusinessError('E_PRINTED_KEY_STALE','教材或空位数已变化，请重新核对答案。','VALIDATION');
  }
  return { printedKey:key };
}

const parseExamples = (text: string) => TextbookExampleSchema.array().parse(JSON.parse(text));
const COLON_SPEAKER_RE = /^(.{1,16})[：:]\s*(.+)$/;

function projectArticleToDialogues(article: { text: string; translation?: string | null }): Array<{ speaker: string; japanese: string; chinese: string }> {
  const rawText = article.text.trim();
  if (!rawText) return [];
  const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);
  const transLines = (article.translation ?? '').split('\n').map(l => l.trim()).filter(Boolean);

  let matchedCount = 0;
  for (const line of lines) {
    const m = COLON_SPEAKER_RE.exec(line);
    if (m && !/^\d+$/.test(m[1]!.trim())) {
      matchedCount++;
    }
  }

  if (matchedCount >= 2 || (matchedCount >= 1 && lines.length === 1)) {
    return lines.map((line, idx) => {
      const m = COLON_SPEAKER_RE.exec(line);
      if (m && !/^\d+$/.test(m[1]!.trim())) {
        const speaker = m[1]!.trim();
        const japanese = m[2]!.trim();
        let chinese = '';
        if (idx < transLines.length) {
          const tm = COLON_SPEAKER_RE.exec(transLines[idx]!);
          chinese = tm ? tm[2]!.trim() : transLines[idx]!;
        }
        return { speaker, japanese, chinese };
      }
      return { speaker: '', japanese: line, chinese: transLines[idx] ?? '' };
    });
  }

  return [{ speaker: '', japanese: article.text, chinese: article.translation ?? '' }];
}

// Index once in source order for both the study content and the reader's dialogues and cards.
function byChapter<T>(rows: T[], chapterId: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = chapterId(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return (id: string) => groups.get(id) ?? [];
}

export function projectTextbook(doc: z.infer<typeof TextbookRowsSchema>): TextbookAST {
  const { chapters } = doc;
  const vocabulary = byChapter(doc.vocabulary, word => word.local.chapterId);
  const grammar = byChapter(doc.grammar, point => point.chapterId);
  const articles = byChapter(doc.articles, article => article.chapterId);
  const sentences = byChapter(doc.sentences, sentence => sentence.chapterId);
  const exercises = byChapter(doc.exercises, exercise => exercise.chapterId);
  const materialByChapter = new Map(doc.materials.map(row => [row.chapterId, row.text]));
  const language = LanguageCodeSchema.parse(doc.language.toUpperCase());
  return { id: doc.id, title: doc.title, shortTitle: doc.title, language, level: '', outlineConfirmed: true,
    ...(doc.sourceFingerprint ? { sourceFingerprint: doc.sourceFingerprint } : {}), totalLessons: chapters.filter(chapter => chapter.kind === 'lesson').length,
    lessons: chapters.map(chapter => ({
      id: chapter.id, title: chapter.title, lessonNumber: chapter.order, kind: chapter.kind, status: chapter.status,
      ...(chapter.startPage ? { startPage: chapter.startPage } : {}), ...(chapter.endPage ? { endPage: chapter.endPage } : {}),
      learningContent: TextbookLearningContentSchema.parse({
        grammar: grammar(chapter.id).map(row => ({ id: row.id, kind: row.kind, title: row.title, explanation: row.explanation, source: row.source, connection: row.connection || undefined, aiExplanation: row.aiExplanation || undefined, examples: parseExamples(row.examplesJson) })),
        vocabulary: vocabulary(chapter.id).map(({local,global}) => ({ id: local.id, vocabularyId: global.id, word: global.word, reading: global.reading || undefined, meaning: local.meaning, level: global.jlptLevel, partOfSpeech: local.partOfSpeech || undefined, pitch: local.pitch || undefined, explanation: local.explanation || undefined, usage: local.usageNotes || undefined, contextNote: local.contextNote || undefined, source: local.source, examples: parseExamples(local.examplesJson) })),
        articles: articles(chapter.id).map(row => ({ id: row.id, title: row.title || undefined, text: row.text, translation: row.translation || undefined, source: row.source })),
        sentences: sentences(chapter.id).map(row => ({ id: row.id, text: row.text, translation: row.translation || undefined, explanation: row.explanation || undefined, speaker: row.speaker || undefined, source: row.source })),
        exercises: exercises(chapter.id).map(row => ({ ...printedAnswerState(row,doc.sourceFingerprint), id: row.id, type: row.type, prompt: row.prompt, options: row.optionsJson ? JSON.parse(row.optionsJson) : undefined, left: row.leftJson ? JSON.parse(row.leftJson) : undefined, right: row.rightJson ? JSON.parse(row.rightJson) : undefined, ...(row.answerJson ? { answer: JSON.parse(row.answerJson) } : {}), difficultyTier: row.difficultyTier, difficultyReason: row.difficultyReason, explanation: row.explanation || undefined, gradingNotes: row.gradingNotes ?? undefined, source: row.source })),
        material: materialByChapter.get(chapter.id) ?? null,
      }),
      vocabularies: vocabulary(chapter.id).map(({ local, global }) => {
        const first = parseExamples(local.examplesJson)[0];
        return { id: local.id, kanji: global.word, kana: global.reading, pos: local.partOfSpeech ?? '', chinese: local.meaning, pitchAccent: local.pitch ?? '',
          ...(first ? { example: { japanese: first.text, chinese: first.translation ?? '' } } : {}) };
      }),
      grammarPoints: grammar(chapter.id).map(point => ({ id: point.id, title: point.title, connection: point.connection ?? '', explanation: point.explanation,
        examples: parseExamples(point.examplesJson).map(example => ({ japanese: example.text, chinese: example.translation ?? '' })) })),
      dialogues: [...articles(chapter.id).flatMap(projectArticleToDialogues),
        ...sentences(chapter.id).map(sentence => ({ speaker: sentence.speaker ?? '', japanese: sentence.text, chinese: sentence.translation ?? '' }))],
      passageMd: articles(chapter.id).map(article => article.text).join('\n\n') || null,
      exercises: exercises(chapter.id).map(exercise => ({ id: exercise.id, type: ExerciseTypeSchema.parse(exercise.type), prompt: exercise.prompt,
        ...(exercise.optionsJson ? { options: StringListSchema.parse(JSON.parse(exercise.optionsJson)) } : {}),
        answer: exercise.answerJson ? (typeof JSON.parse(exercise.answerJson) === 'string' ? JSON.parse(exercise.answerJson) as string : exercise.answerJson) : '',
        ...(exercise.explanation ? { explanation: exercise.explanation } : {}) })),
    })),
  };
}

export function savedTextbookNode(ast: TextbookAST, nodeId: string) {
  const node = ast.lessons.find(item => item.id === nodeId);
  if (!node) return err(new BusinessError('E_NOT_FOUND', '未找到保存的目录节点', 'LEARNER_STATE'));
  const planned = planTextbookTasks(ast.lessons.map(item => ({ ...item, level: item.kind ?? 'lesson' })));
  if (!planned.ok) return err(planned.error);
  const task = planned.value.find(task => task.entries.some(entry => entry.id === node.id));
  const entries = task ? [...task.ancestors, ...task.entries] : [];
  return ok({
    nodeId: node.id, title: node.title, status: node.status, content: node.content ?? null,
    ...(node.learningContent ? { learningContent: node.learningContent } : {}),
    directory: entries.map((entry, index) => ({ id: entry.id, title: entry.title, level: entry.level,
      parentId: entry.parentId, startPage: entry.startPage, endPage: entry.endPage, sortOrder: index + 1 })),
  });
}
