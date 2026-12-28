import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { ChapterManifestSchema, PrintedKeySchema, type PrintedKey } from '@lexdistill/document-model';
import type { PrintedRef } from '@lexdistill/protocol';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { desktopOwner as userId } from './desktop-owner.js';
export type VerifiedLayout = { lesson: string; group: string; first: number; count: number };
type Action = { kind: 'read' } | ({ kind: 'confirm'; basis: string; key: PrintedKey } & VerifiedLayout);
export type PrintedRequest = {
  operation: 'studyPrinted';
  userId: string;
  query: PrintedRef & { action: Action };
};

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const unavailable = () =>
  new BusinessError('E_PRINTED_STORAGE', '本机无法核实题目或保存结果，请刷新练习后核对。', 'DATABASE', true);
const context = z
  .object({
    kind: z.literal('read'),
    prompt: z.string().min(1),
    chapterTitle: z.string().min(1),
    answerCount: z.number().int().min(1).max(100),
    fingerprint: digest,
    basis: digest,
    chapters: ChapterManifestSchema,
  })
  .strict();

async function attempt<T>(run: () => Promise<T>) {
  try {
    return ok(await run());
  } catch (cause) {
    return err(cause instanceof BusinessError ? cause : unavailable());
  }
}

export function createDesktopPrinted(send: (request: PrintedRequest) => Promise<unknown>) {
  async function run(ref: PrintedRef, action: Action) {
    const raw = await send({ operation: 'studyPrinted', userId, query: { ...ref, action } });
    const error = z
      .object({ error: z.enum(['stale', 'missing', 'invalid']) })
      .strict()
      .safeParse(raw);
    if (error.success) {
      if (action.kind === 'confirm')
        throw new BusinessError('E_PRINTED_KEY_STALE', '题目或答案已变化，请重新核对。', 'VALIDATION');
      throw new BusinessError(
        'E_PRINTED_KEY_SCOPE',
        '此题无需核对、已核对或不在当前教材中，请刷新练习。',
        'VALIDATION'
      );
    }
    const parsed = z
      .object({
        operation: z.literal('studyPrinted'),
        userId: z.literal(userId),
        documentId: z.literal(ref.documentId),
        chapterId: z.literal(ref.chapterId),
        exerciseId: z.literal(ref.exerciseId),
        result: z.unknown(),
      })
      .strict()
      .safeParse(raw);
    if (!parsed.success) throw unavailable();
    return parsed.data.result;
  }
  return {
    read: (ref: PrintedRef) =>
      attempt(async () => {
        const parsed = context.safeParse(await run(ref, { kind: 'read' }));
        if (
          !parsed.success ||
          !parsed.data.chapters.some((c) => c.id === ref.chapterId && c.title === parsed.data.chapterTitle)
        )
          throw unavailable();
        return parsed.data;
      }),
    confirm: (ref: PrintedRef, basis: string, raw: PrintedKey, layout: VerifiedLayout) =>
      attempt(async () => {
        const key = PrintedKeySchema.parse(raw);
        const result = await run(ref, { kind: 'confirm', basis, key, ...layout });
        const parsed = z
          .object({ kind: z.literal('confirm'), basis: z.literal(basis), key: PrintedKeySchema })
          .strict()
          .safeParse(result);
        if (!parsed.success || !isDeepStrictEqual(parsed.data.key, key)) throw unavailable();
        return parsed.data.key;
      }),
  };
}
