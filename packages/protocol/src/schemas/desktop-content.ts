import { z } from 'zod';
import { GeneratedQuestionSchema } from './quiz.js';
import { TargetLanguageSchema } from './profile.js';

const text = z.string().min(1);
const kind = z.enum(['quiz', 'writing', 'dictation']);
const writing = z.object({
  id: text,
  category: z.string(),
  chinesePrompt: text,
  contextHint: z.string(),
  testedSkillId: text,
  standardAnswer: text,
  grammarFocus: z.string(),
});
const dictation = z.object({
  id: text,
  sourceLesson: z.string(),
  speaker: z.string(),
  fullJapanese: text,
  chinese: z.string(),
  blankPrompt: text,
  clozeDisplay: z.string(),
  targetWord: text,
  furiganaHint: z.string(),
  categoryTag: z.string(),
  testedSkillId: text,
  grammarExplanation: z.string(),
});

const contentRequest = z
  .object({
    kind,
    language: TargetLanguageSchema,
    requestId: z.string().uuid(),
    count: z.number().int().min(1).max(20),
    difficulty: z.number().int().min(1).max(5),
    skillId: text.max(256).optional(),
    format: text.optional(),
    genre: text.max(128).optional(),
    collect: z.boolean(),
    collectionTitle: text.max(512).optional(),
  })
  .strict();

export type DesktopContentRequest = z.infer<typeof contentRequest>;
export const desktopContentRequest = (input: Omit<DesktopContentRequest, 'requestId'>) =>
  contentRequest.parse({ ...input, requestId: crypto.randomUUID() });

export function parseDesktopContent(raw: unknown, userId: string, req: DesktopContentRequest) {
  const parsed = z
    .object({
      userId: z.literal(userId),
      requestId: z.literal(req.requestId),
      language: z.literal(req.language),
      kind: z.literal(req.kind),
      summary: text,
      questions: GeneratedQuestionSchema.array().min(1).max(req.count),
      writingPrompts: writing.array().optional(),
      dictationItems: dictation.array().optional(),
      collectionId: req.collect ? z.literal('pcol_content_' + req.requestId) : z.never().optional(),
    })
    .strict()
    .safeParse(raw);
  if (parsed.success) {
    const { questions, writingPrompts, dictationItems } = parsed.data;
    const prefix = req.language === 'ja' ? 'jp.' : req.language + '.';
    const match = questions.every((q, i) => {
      if (!q.id || !q.testedSkillId.startsWith(prefix) || !q.correctAnswer.trim()) return false;
      if (req.kind === 'writing') {
        const p = writingPrompts?.[i];
        return (
          q.type === 'TRANSLATION' &&
          p?.id === q.id &&
          p.chinesePrompt === q.prompt &&
          p.standardAnswer === q.correctAnswer &&
          p.testedSkillId === q.testedSkillId
        );
      }
      if (req.kind === 'dictation') {
        const d = dictationItems?.[i];
        return (
          q.type === 'LISTENING_DICTATION' &&
          d?.id === q.id &&
          d.fullJapanese === q.dictation?.fullJapanese &&
          d.targetWord === q.correctAnswer &&
          d.testedSkillId === q.testedSkillId
        );
      }
      return !q.dictation && q.type !== 'LISTENING_DICTATION' && (!req.format || q.type === req.format);
    });
    if (
      match &&
      new Set(questions.map((q) => q.id)).size === questions.length &&
      (req.kind === 'writing'
        ? writingPrompts?.length === questions.length && questions.length === req.count
        : !writingPrompts) &&
      (req.kind === 'dictation' ? dictationItems?.length === questions.length : !dictationItems)
    )
      return parsed.data;
  }
  throw new Error('组题结果与本次练习不符，请先刷新练习集。');
}
export type DesktopContent = ReturnType<typeof parseDesktopContent>;
