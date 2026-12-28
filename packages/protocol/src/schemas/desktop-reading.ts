import { z } from 'zod';
import { GenerateReadingSetInputSchema, ReadingPassageSetSchema, type ReadingPassageSet } from './reading.js';

export const readingTopics = { JA: '日常生活', EN: 'education and media literacy', KO: '시사·생활' } as const;
const codes = { EN: 'en', JA: 'ja', KO: 'ko' } as const;
const receipt = z
  .object({
    userId: z.string(),
    requestId: z.string().uuid(),
    data: ReadingPassageSetSchema,
  })
  .strict();

export function desktopReadingTemplate(
  input: Pick<ReadingPassageSet, 'language' | 'difficulty' | 'topic'>,
  requestId: string = crypto.randomUUID()
) {
  const { language, difficulty, topic } = GenerateReadingSetInputSchema.parse(input);
  return { language: codes[language], difficulty, topic, requestId: z.string().uuid().parse(requestId) };
}
export type DesktopReadingTemplate = ReturnType<typeof desktopReadingTemplate>;

export function parseDesktopReadingTemplate(raw: unknown, userId: string, request: DesktopReadingTemplate) {
  const parsed = receipt.safeParse(raw);
  const set = parsed.data?.data;
  if (
    !set ||
    parsed.data?.userId !== userId ||
    parsed.data.requestId !== request.requestId ||
    set.id !== 'read_ai_' + request.requestId ||
    set.origin !== 'ai' ||
    set.sourceKind !== 'local_template' ||
    set.sourceUrl !== undefined ||
    codes[set.language] !== request.language ||
    set.difficulty !== request.difficulty ||
    set.topic !== request.topic ||
    !set.questions.length ||
    set.questions.some(
      (q, i) => q.id !== set.id + '_q' + (i + 1) || !q.options.some((opt) => opt.key === q.correctAnswer)
    )
  ) {
    throw new Error('本地篇目回执与当前请求不符，请重新读取或重试。');
  }
  return set;
}
