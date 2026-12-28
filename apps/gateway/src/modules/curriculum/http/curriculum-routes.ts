import type { CurriculumRepository } from '../../../infrastructure/repositories/curriculum.js';
import { z } from 'zod';
import { Hono } from 'hono';
import { validator } from 'hono/validator';
import { isOk, BusinessError, generateId } from '@lexdistill/shared';
import {
  listNewsTopics, GenerateReadingSetInputSchema,
  SubmitReadingPracticeSchema, SubmitReadingReviewSchema,
  HangulPracticeInputSchema, KanaPracticeInputSchema,
  type ReadingPassageOrigin,
  type ReadingPassageSet,
  desktopReadingTemplate, readingTopics,
} from '@lexdistill/protocol';
import { formatBusinessErrorResponse } from '../../../errors/http-error-handler.js';
import { generateNewsPassage } from '../application/generate-news-passage.js';
import { readingTemplate } from '../application/reading-template.js';
import type { GatewayDeps } from '../../../composition/gateway-deps.js';
import type { KanaPracticeScriptType } from '@lexdistill/learner-core';

const readingInput = GenerateReadingSetInputSchema.extend({requestId: z.string().uuid().optional()});
const requestId=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional();
const kanaInput=KanaPracticeInputSchema.extend({requestId,kanaId:z.string().trim().min(1).max(4096)});
const hangulInput=HangulPracticeInputSchema.extend({requestId,hangulId:z.string().trim().min(1).max(4096)});

function parseKanaQueueLimit(value: string | undefined): number {
  if (!value) return 10;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 10;
  if (parsed === 0) return 0;
  return Math.min(104, Math.max(1, Math.floor(parsed)));
}

function parseKanaScriptType(value: string | undefined): KanaPracticeScriptType {
  if (value === 'KATAKANA' || value === 'ROMAJI') return value;
  return 'HIRAGANA';
}

/** 课程域路由：假名、阅读、发音（G2 迁移，行为不变）。 */
export function createCurriculumRoutes(deps: GatewayDeps<CurriculumRepository>) {
  return new Hono()
  // 8. 五十音与假名课程底座 (Curriculum Kana)
  .get(
    '/api/curriculum/kana/queue/:userId',
    validator('query', (value) =>
      value as { types?: string; kanaIds?: string; scriptType?: string; limit?: string }
    ),
    async (c) => {
    const requestedTypes = (c.req.query('types') ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.length > 0)
      .slice(0, 5);
    const options = {
      scriptType: parseKanaScriptType(c.req.query('scriptType')),
      limit: parseKanaQueueLimit(c.req.query('limit')),
      ...(requestedTypes.length > 0 ? { types: requestedTypes } : {}),
      ...(c.req.query('kanaIds') ? { kanaIds: c.req.query('kanaIds')!.split(',').filter(Boolean).slice(0, 104) } : {}),
    };
    const res = await deps.repo.getAdaptiveKanaQueue(c.req.param('userId'), options);
    if (isOk(res)) return c.json(res.value);
    return formatBusinessErrorResponse(c, res.error);
    }
  )
  .get('/api/curriculum/kana', async (c) => {
    const type = c.req.query('type');
    const res = await deps.repo.getCurriculumKana(type);
    if (isOk(res)) return c.json(res.value);
    return formatBusinessErrorResponse(c, res.error);
  })
  .post(
    '/api/curriculum/kana/practice/:userId',
    validator('json', (value) => value as Record<string, unknown>),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const parsed = kanaInput.safeParse(c.req.valid('json'));
        if (!parsed.success) return c.json({error:'练习编号、判定或书写类型无效。'},400);
        const { kanaId, isCorrect, scriptType, requestId }=parsed.data;
        const res = await deps.repo.recordKanaPractice(userId, kanaId, isCorrect, scriptType, requestId);
        if (isOk(res)) return c.json({ success: true, ...res.value });
        return formatBusinessErrorResponse(c, res.error);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'recordKanaPractice');
      }
    }
  )
  // 8b. 谚文字母课程底座 (Curriculum Hangul)
  .get('/api/curriculum/hangul', async (c) => {
    const type = c.req.query('type');
    const res = await deps.repo.getCurriculumHangul(type);
    if (isOk(res)) return c.json(res.value);
    return formatBusinessErrorResponse(c, res.error);
  })
  .post(
    '/api/curriculum/hangul/practice/:userId',
    validator('json', (value) => value as Record<string, unknown>),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const parsed = hangulInput.safeParse(c.req.valid('json'));
        if (!parsed.success) return c.json({error:'练习编号、判定或书写类型无效。'},400);
        const { hangulId, isCorrect, scriptType, requestId }=parsed.data;
        const res = await deps.repo.recordHangulPractice(userId, hangulId, isCorrect, scriptType, requestId);
        if (isOk(res)) return c.json({ success: true, ...res.value });
        return formatBusinessErrorResponse(c, res.error);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'recordHangulPractice');
      }
    }
  )
  // 9. 阅读理解工作室 (Reading Comprehension)
  .get(
    '/api/reading/sets/:userId',
    validator('query', (value) => value as { origin?: string; lang?: string }),
    async (c) => {
      const userId = c.req.param('userId');
      const origin = c.req.query('origin') as ReadingPassageOrigin | undefined;
      const lang = c.req.query('lang') as ReadingPassageSet['language'] | undefined;
      const res = await deps.repo.listReadingSets(userId, origin, lang);
      if (isOk(res)) return c.json(res.value);
      return formatBusinessErrorResponse(c, res.error);
    }
  )
  .get('/api/reading/news-topics', (c) => c.json(listNewsTopics()))
  .get('/api/curriculum/pitch', async (c) => {
    const q = c.req.query('q') || '';
    const tool = deps.server.toolRegistry.get('learning.curriculum');
    if (!tool) {
      return formatBusinessErrorResponse(
        c,
        new BusinessError('E_TOOL_MISSING', 'learning.curriculum 未注册', 'TOOL_EXECUTION')
      );
    }
    const res = await tool.execute(
      {
        action: q ? 'lookup_pitch' : 'list_pitch_benchmarks',
        filters: q ? { query: q } : undefined,
      },
      { userId: 'system', sessionId: 'http_pitch' }
    );
    if (isOk(res)) return c.json(res.value);
    return formatBusinessErrorResponse(c, res.error);
  })
  .post(
    '/api/reading/generate/:userId',
    validator('json', (value) => value as Record<string, unknown>),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const body = c.req.valid('json');
        const parsed = readingInput.safeParse(body);
        if (!parsed.success || parsed.data.origin === 'user_import') {
          return c.json({ error: '篇目来源、语种或难度无效。' }, 400);
        }
        const { origin, difficulty, language } = parsed.data;
        const topic = body.topic === undefined ? readingTopics[language] : parsed.data.topic;

        if (origin === 'ai') {
          const native = deps.repo.courseFor(userId);
          const id = generateId('read_ai');
          const saved = native
            ? await native.readingTemplate(desktopReadingTemplate({ language, difficulty, topic }, parsed.data.requestId))
            : await deps.repo.saveReadingSet(userId, {
                id, origin, language, difficulty, topic, sourceKind: 'local_template',
                createdAt: new Date().toISOString(), ...readingTemplate({ language, difficulty, topic, newSetId: id }),
              });
          return isOk(saved) ? c.json(saved.value) : formatBusinessErrorResponse(c, saved.error);
        }

        const id = generateId('read_news');
        const news = await generateNewsPassage({ setId: id, topic, language });
        const newSet: ReadingPassageSet = {
          id, origin, language, difficulty, topic,
          title: news.title, sourceLabel: news.sourceLabel, sourceUrl: news.sourceUrl,
          body: news.persistBody, questions: news.questions, createdAt: new Date().toISOString(),
          sourceKind: news.sourceKind, fetchStatus: news.fetchStatus, publisher: news.publisher,
        };
        // Only the public summary is persisted. The full excerpt is for this response only.
        const res = await deps.repo.saveReadingSet(userId, news.sourceKind === 'full_text'
          ? { ...newSet, sourceKind: 'rss_summary', sourceLabel: news.publisher + ' · RSS 摘要' }
          : newSet);
        if (isOk(res)) {
          if (news.body && news.body !== news.persistBody) return c.json({ ...newSet, body: news.body });
          return c.json(res.value);
        }
        return formatBusinessErrorResponse(c, res.error);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'generateReadingSet');
      }
    }
  )
  .post(
    '/api/reading/practice/:userId',
    validator('json', (value) => value as Record<string, unknown>),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const body = c.req.valid('json');
        const parsed = SubmitReadingPracticeSchema.safeParse(body);
        if (!parsed.success) return c.json({ error: '请提交完整的阅读选项和作答轮次。' }, 400);
        const res = await deps.repo.recordReadingPractice(userId, parsed.data);
        if (isOk(res)) return c.json({ success: true, ...res.value });
        return formatBusinessErrorResponse(c, res.error);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'recordReadingPractice');
      }
    }
  )
  .post('/api/reading/review/:userId', validator('json', value => value as Record<string, unknown>), async c => {
    const input = SubmitReadingReviewSchema.safeParse(c.req.valid('json'));
    if (!input.success) return c.json({ error: '复测请求无效。' }, 400);
    const result = deps.repo.recordReadingReview(c.req.param('userId'), input.data);
    return result.ok ? c.json(result.value) : formatBusinessErrorResponse(c, result.error);
  })
  // 语法讲义（先讲后测）：列表（含学完态）+ 学完打卡（幂等）。
  .get('/api/lessons/:userId', async (c) => {
    try {
      const res = await deps.repo.listLessons(c.req.param('userId'), c.req.query('lang') ?? '');
      if (isOk(res)) return c.json(res.value);
      return formatBusinessErrorResponse(c, res.error);
    } catch (e) {
      return formatBusinessErrorResponse(c, e, 'listLessons');
    }
  })
  .post(
    '/api/lessons/:userId/complete',
    validator('json', (value) => value as Record<string, unknown>),
    async (c) => {
      try {
        const body = c.req.valid('json');
        const res = await deps.repo.completeLesson(
          c.req.param('userId'),
          String(body.skillId || '')
        );
        if (isOk(res)) return c.json(res.value);
        return formatBusinessErrorResponse(c, res.error);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'completeLesson');
      }
    }
  )
;
}
