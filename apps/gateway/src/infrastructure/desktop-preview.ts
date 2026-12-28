import { z } from 'zod';
import { BusinessError } from '@lexdistill/shared';
import {
  ReadingCoachContextSchema,
  FocusContextSchema,
  type TargetLanguageCode,
  type FocusTarget,
} from '@lexdistill/protocol';
import { desktopOwner as userId } from './desktop-owner.js';

type Query = { language: TargetLanguageCode; paperId: string } & (
  { kind: 'coach' } | { kind: 'focus'; ordinal: number }
);
export type PreviewEvidenceRequest = { operation: 'studyPreviewEvidence'; userId: string; query: Query };
export function createDesktopPreviewEvidence(send: (input: PreviewEvidenceRequest) => Promise<unknown>) {
  async function read<T extends { language: TargetLanguageCode }>(
    query: Query,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>
  ): Promise<{ context: T; revision: string }> {
    const raw = await send({ operation: 'studyPreviewEvidence', userId, query });
    if (
      z
        .object({ error: z.enum(['invalid', 'stale', 'missing']) })
        .strict()
        .safeParse(raw).success
    )
      throw new BusinessError(
        'E_ASSESSMENT_INPUT',
        '当前语种、已交卷试卷或独立首答记录不匹配，请刷新后重新预览。',
        'VALIDATION'
      );
    const data = z
      .object({
        operation: z.literal('studyPreviewEvidence'),
        userId: z.literal(userId),
        language: z.literal(query.language),
        kind: z.literal(query.kind),
        paperId: z.literal(query.paperId),
        ordinal: z.literal(query.kind === 'coach' ? null : query.ordinal),
        context: z.unknown(),
        revision: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .strict()
      .safeParse(raw);
    const context = schema.safeParse(data.success ? data.data.context : null);
    if (!data.success || !context.success || context.data.language !== query.language)
      throw new BusinessError('E_ASSESSMENT_STORAGE', '无法核对本机预览依据，请重新打开试卷。', 'DATABASE');
    return { context: context.data, revision: data.data.revision };
  }
  return {
    coach: (language: TargetLanguageCode, paperId: string) =>
      read({ kind: 'coach', language, paperId }, ReadingCoachContextSchema),
    focus: (language: TargetLanguageCode, focus: FocusTarget) =>
      read({ kind: 'focus', language, ...focus }, FocusContextSchema),
  };
}
