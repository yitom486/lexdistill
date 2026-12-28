import { z } from 'zod';
import {
  BusinessError,
  err,
  ok,
  inferLanguageFromSkillId,
  normalizeTrackLanguage,
  type TrackLanguage,
} from '@lexdistill/shared';
import {
  parseDesktopKana,
  parseDesktopContent,
  parseDesktopReadingTemplate,
  type DesktopReadingTemplate,
  type DesktopContentRequest,
  parseDesktopHangul,
  parseDesktopKanaQueue,
  parseDesktopLessons,
  parseDesktopCompletion,
  parseDesktopDrill,
  parseDesktopKanaWords,
  parseDesktopHangulWords,
  ReadingPassageSetSchema,
  type ReadingPassageSet,
  type ReadingPassageOrigin,
  type DesktopDrill,
  type DesktopKanaScope,
} from '@lexdistill/protocol';
import type { AdaptiveKanaQueueOptions } from '@lexdistill/learner-core';
import { desktopOwner as userId } from './desktop-owner.js';

type Script = 'HIRAGANA' | 'KATAKANA';
type Query =
  | { action: 'generate'; request: DesktopContentRequest }
  | { action: 'kana' | 'hangul'; kind?: string | undefined }
  | { action: 'queue'; request: DesktopKanaScope }
  | { action: 'words'; request: { language: 'ja' | 'ko'; count: number; script?: Script | undefined } }
  | { action: 'drill'; language: 'ja' | 'ko'; answer: DesktopDrill }
  | { action: 'lessons'; language: TrackLanguage }
  | { action: 'complete'; language: TrackLanguage; skillId: string }
  | { action: 'readingTemplate'; request: DesktopReadingTemplate }
  | { action: 'readings'; origin?: ReadingPassageOrigin | undefined; language?: TrackLanguage | undefined }
  | { action: 'save'; set: ReadingPassageSet };
export type CurriculumRequest = { operation: 'studyCurriculum'; userId: string; query: Query };

const owner = z.literal(userId);
const envelope = (action: 'kana' | 'hangul') =>
  z.object({ userId: owner, action: z.literal(action), data: z.array(z.unknown()) }).strict();
export function createDesktopCurriculum(send: (input: CurriculumRequest) => Promise<unknown>) {
  async function run<T>(query: Query, parse: (raw: unknown) => T) {
    const raw = await send({ operation: 'studyCurriculum', userId, query });
    const error = z
      .object({ error: z.enum(['invalid', 'stale', 'missing']) })
      .strict()
      .safeParse(raw);
    if (error.success) {
      if (error.data.error === 'missing' && query.action === 'generate')
        return err(
          new BusinessError(
            'E_CONTENT_EMPTY',
            '暂无符合条件的练习题，请先完成讲义或调整考点。',
            'TOOL_EXECUTION'
          )
        );
      if (error.data.error === 'missing' && query.action === 'words')
        return err(
          new BusinessError(
            'E_CONTENT_EMPTY',
            '本机暂无可用词语，请先安装对应语种的词典包。',
            'TOOL_EXECUTION',
            false
          )
        );
      if (error.data.error === 'missing' && query.action === 'complete')
        return err(new BusinessError('E_LESSON_NOT_FOUND', '没有这篇讲义', 'VALIDATION'));
      return err(
        new BusinessError('E_INVALID_INPUT', '课程内容或请求编号不符，请核对后再试。', 'VALIDATION')
      );
    }
    try {
      return ok(parse(raw));
    } catch {
      return err(
        new BusinessError(
          'E_COURSE_UNCONFIRMED',
          '无法核对本机课程回执，请先刷新学习记录。',
          'DATABASE',
          false
        )
      );
    }
  }
  return {
    generate: (request: DesktopContentRequest) =>
      run({ action: 'generate', request }, (raw) => parseDesktopContent(raw, userId, request)),
    kana: (kind?: string) =>
      run({ action: 'kana', kind: kind || undefined }, (raw) =>
        parseDesktopKana(envelope('kana').parse(raw).data, kind)
      ),
    hangul: (kind?: string) =>
      run({ action: 'hangul', kind: kind || undefined }, (raw) =>
        parseDesktopHangul(envelope('hangul').parse(raw).data, kind)
      ),
    kanaWords: (count: number, script: Script) =>
      run({ action: 'words', request: { language: 'ja', count, script } }, (raw) =>
        parseDesktopKanaWords(raw, userId, count)
      ),
    hangulWords: (count: number) =>
      run({ action: 'words', request: { language: 'ko', count } }, (raw) =>
        parseDesktopHangulWords(raw, userId, count)
      ),
    queue(options?: AdaptiveKanaQueueOptions) {
      const request = {
        types: [...(options?.types ?? [])],
        ...(options?.kanaIds && { kanaIds: [...options.kanaIds] }),
        scriptType: options?.scriptType ?? 'HIRAGANA',
        limit: options?.limit ?? 10,
      };
      return run({ action: 'queue', request }, (raw) => parseDesktopKanaQueue(raw, userId, request));
    },
    drill(
      language: 'ja' | 'ko',
      itemId: string,
      isCorrect: boolean,
      scriptType: DesktopDrill['scriptType'],
      requestId: string = crypto.randomUUID()
    ) {
      const answer = { itemId, isCorrect, scriptType, requestId };
      return run({ action: 'drill', language, answer }, (raw) => ({
        proficiency: parseDesktopDrill(raw, userId, language, answer).proficiency,
      }));
    },
    lessons(track: string) {
      const language = normalizeTrackLanguage(track);
      return run({ action: 'lessons', language }, (raw) => parseDesktopLessons(raw, userId, language));
    },
    complete(skill: string) {
      const skillId = skill.trim(),
        language = inferLanguageFromSkillId(skillId);
      return run({ action: 'complete', language, skillId }, (raw) =>
        parseDesktopCompletion(raw, userId, language, skillId)
      );
    },
    readingTemplate: (request: DesktopReadingTemplate) =>
      run({ action: 'readingTemplate', request }, (raw) => parseDesktopReadingTemplate(raw, userId, request)),
    readings(origin?: ReadingPassageOrigin, track?: ReadingPassageSet['language']) {
      const language = track === undefined ? undefined : normalizeTrackLanguage(track);
      return run(
        { action: 'readings', language, origin },
        (raw) =>
          z
            .object({
              userId: owner,
              action: z.literal('readings'),
              language: z.literal(language ?? null),
              origin: z.literal(origin ?? null),
              data: ReadingPassageSetSchema.array().refine(
                (rows) =>
                  new Set(rows.map((row) => row.id)).size === rows.length &&
                  rows.every((r) => (!origin || r.origin === origin) && (!track || r.language === track))
              ),
            })
            .strict()
            .parse(raw).data
      );
    },
    save(set: ReadingPassageSet) {
      return run(
        { action: 'save', set },
        (raw) =>
          z
            .object({
              userId: owner,
              action: z.literal('save'),
              data: ReadingPassageSetSchema.refine(
                (r) =>
                  r.id === set.id &&
                  r.origin === set.origin &&
                  r.language === set.language &&
                  r.body === set.body &&
                  r.title === set.title &&
                  r.sourceKind !== 'full_text' &&
                  JSON.stringify(r.questions) ===
                    JSON.stringify(ReadingPassageSetSchema.shape.questions.parse(set.questions))
              ),
            })
            .strict()
            .parse(raw).data
      );
    },
  };
}
export type DesktopCurriculum = ReturnType<typeof createDesktopCurriculum>;
