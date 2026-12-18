import type { ContentRepository } from '../ports.js';
import { Hono } from 'hono';
import { validator } from 'hono/validator';
import { isOk, BusinessError, generateId } from '@lexdistill/shared';
import {
  AnnotationKindSchema,
  DocumentSourceKindSchema,
} from '@lexdistill/protocol';
import { formatBusinessErrorResponse } from '../../../errors/http-error-handler.js';
import type { RouteDeps } from '../../../composition/gateway-deps.js';

type Dependencies = RouteDeps<'listContentSegments' | 'recordReadingExposures', ContentRepository>;

/** 文库域路由：文档与批注（G2 迁移，行为不变）。 */

/** P3-2 段文本预览上限（响应防膨胀；完整文本走段投影源，不经文档 GET）。 */
const SEGMENT_TEXT_PREVIEW = 200;

export type AstJsonClass =
  | { kind: 'none' }
  | { kind: 'non-textbook' }
  | { kind: 'invalid'; code: 'E_INVALID_INPUT' | 'E_LEGACY_TEXTBOOK_AST_RETIRED'; message: string };

/**
 * POST /api/documents 输入边界分类器（纯函数）：
 * - 无 astJson → none（普通 saveDocument）；
 * - 已知合法非教材形（白名单：`{questions: [...]}` 阅读/新闻形，无 lessons）→ non-textbook；
 * - 含 lessons 的旧版整书 AST 直写 → invalid/E_LEGACY_TEXTBOOK_AST_RETIRED（引导走教材流水线）；
 * - JSON 非法 / 其他未知形态 → invalid/E_INVALID_INPUT（绝不静默当普通文档保存）。
 */
export function classifyDocumentAstJson(raw: unknown): AstJsonClass {
  if (raw === undefined || raw === null || raw === '') return { kind: 'none' };
  let parsed: unknown;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { kind: 'invalid', code: 'E_INVALID_INPUT', message: '文档结构不是合法 JSON，请检查后重试' };
    }
  } else {
    parsed = raw;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'invalid', code: 'E_INVALID_INPUT', message: '文档结构不是合法对象，请检查后重试' };
  }
  const rec = parsed as Record<string, unknown>;
  if (Array.isArray(rec.lessons)) {
    return {
      kind: 'invalid',
      code: 'E_LEGACY_TEXTBOOK_AST_RETIRED',
      message: '旧版整书 JSON 直写接口已退役，请使用教材导入流水线',
    };
  }
  // 已知合法非教材形白名单：阅读/新闻 `{questions: [...]}`（种子与阅读管线直写，路由透传兼容）。
  if (Array.isArray(rec.questions)) return { kind: 'non-textbook' };
  return { kind: 'invalid', code: 'E_INVALID_INPUT', message: '未知文档结构（非教材亦非已知阅读形），未保存' };
}

/** Hono validator 只保证 Record 形状；字符串字段在此处一次性收窄（非字符串一律 undefined）。 */
function strField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' ? value : undefined;
}

/** 文档来源标记：非法值回退 user_import（种子/正常写入均为合法枚举，不受影响）。 */
function coerceDocumentSourceKind(value: unknown): 'user_import' | 'system' | 'ai_generated' | 'news' | 'curriculum_textbook' {
  const parsed = DocumentSourceKindSchema.safeParse(value);
  return parsed.success ? parsed.data : 'user_import';
}
export function createLibraryRoutes(deps: Dependencies) {
  return new Hono()
  // 6. 文档与教材 (Documents)
  .get('/api/documents/:userId', async (c) => {
    const userId = c.req.param('userId');
    const sourceKind = c.req.query('sourceKind');
    const res = await deps.repo.listDocuments(userId, sourceKind);
    if (isOk(res)) return c.json(res.value);
    return formatBusinessErrorResponse(c, res.error);
  })
  .get('/api/documents/:userId/:documentId', async (c) => {
    const userId = c.req.param('userId');
    const documentId = c.req.param('documentId');
    const res = await deps.repo.getDocumentById(documentId);
    if (isOk(res)) {
      // Ownership 边界（P1-C0.8 Task 0）：private 文档仅 owner 可读；
      // 公共种子（curriculum_textbook）保持可见；其余统一 E_NOT_FOUND，不泄露存在性。
      if (!res.value || (res.value.userId !== userId && res.value.sourceKind !== 'curriculum_textbook')) {
        return formatBusinessErrorResponse(
          c,
          new BusinessError('E_NOT_FOUND', '未找到指定的教材或文档', 'LEARNER_STATE')
        );
      }
      // P3-2 opt-in segments 桥：默认关闭（形状不变）；开启时附段地址，
      // 文本截断防膨胀（SEGMENT_TEXT_PREVIEW），跨用户口径与上同。
      if (c.req.query('includeSegments') === 'true') {
        const segs = await deps.repo.listContentSegments(documentId);
        if (!isOk(segs)) return formatBusinessErrorResponse(c, segs.error, 'documentSegments');
        return c.json({
          ...res.value,
          segments: segs.value.map((s) => ({
            ...s,
            text: s.text.length > SEGMENT_TEXT_PREVIEW ? s.text.slice(0, SEGMENT_TEXT_PREVIEW) : s.text,
            truncated: s.text.length > SEGMENT_TEXT_PREVIEW,
          })),
        });
      }
      return c.json(res.value);
    }
    return formatBusinessErrorResponse(c, res.error);
  })
  // 阅读位置：每用户每文档一条游标（locator 不透明，前端组装 lessonId/offset/page）。
  .get('/api/documents/:userId/:documentId/position', async (c) => {
    const res = await deps.repo.getReadingPosition(c.req.param('userId'), c.req.param('documentId'));
    if (isOk(res)) return c.json({ position: res.value });
    return formatBusinessErrorResponse(c, res.error, 'readingPositionGet');
  })
  .put('/api/documents/:userId/:documentId/position', async (c) => {
    try {
      const body = (await c.req.json().catch(() => null)) as { locator?: unknown } | null;
      const res = await deps.repo.saveReadingPosition(
        c.req.param('userId'),
        c.req.param('documentId'),
        body?.locator
      );
      if (isOk(res)) return c.json({ position: res.value });
      return formatBusinessErrorResponse(c, res.error, 'readingPositionSave');
    } catch (e) {
      return formatBusinessErrorResponse(c, e, 'readingPositionSave');
    }
  })
  // 打开课次即记（reading 源）：课文生词表记为见过，同课同天一次（幂等）。
  .post('/api/documents/:userId/:documentId/reading-exposures', async (c) => {
    try {
      const body = (await c.req.json().catch(() => null)) as {
        lessonId?: unknown;
        language?: unknown;
        terms?: unknown;
      } | null;
      const termsRaw = Array.isArray(body?.terms) ? body.terms : [];
      const terms: Array<{ headword: string; reading?: string }> = [];
      for (const t of termsRaw.slice(0, 50)) {
        if (!t || typeof t !== 'object') {
          return formatBusinessErrorResponse(
            c,
            new BusinessError('E_INVALID_INPUT', '某词条不正确', 'VALIDATION')
          );
        }
        const rec = t as Record<string, unknown>;
        if (typeof rec.headword !== 'string' || !rec.headword.trim()) {
          return formatBusinessErrorResponse(
            c,
            new BusinessError('E_INVALID_INPUT', '某词条 headword 非法', 'VALIDATION')
          );
        }
        terms.push({
          headword: rec.headword,
          ...(typeof rec.reading === 'string' ? { reading: rec.reading } : {}),
        });
      }
      const res = await deps.repo.recordReadingExposures({
        userId: c.req.param('userId'),
        language: typeof body?.language === 'string' ? body.language : '',
        documentId: c.req.param('documentId'),
        lessonId: typeof body?.lessonId === 'string' ? body.lessonId : '',
        terms,
      });
      if (isOk(res)) return c.json(res.value);
      return formatBusinessErrorResponse(c, res.error, 'readingExposures');
    } catch (e) {
      return formatBusinessErrorResponse(c, e, 'readingExposures');
    }
  })
  .post(
    '/api/documents/:userId',
    validator('json', (value) => value as Record<string, unknown>),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const body = c.req.valid('json');
        const now = new Date().toISOString();
        const docItem = {
          id: strField(body, 'id') || generateId('doc'),
          userId,
          title: strField(body, 'title') || '未命名教材/文档',
          sourceKind: coerceDocumentSourceKind(body.sourceKind),
          language: strField(body, 'language') || 'ja',
          content: strField(body, 'content') || '',
          astJson: body.astJson
            ? typeof body.astJson === 'string'
              ? body.astJson
              : JSON.stringify(body.astJson)
            : undefined,
          topic: strField(body, 'topic'),
          difficulty: body.difficulty ? Number(body.difficulty) : undefined,
          sourceUrl: strField(body, 'sourceUrl'),
          sourcePublisher: strField(body, 'sourcePublisher'),
          examTag: strField(body, 'examTag'),
          createdAt: strField(body, 'createdAt') || now,
          updatedAt: now,
        };
        // Ownership 边界（P1-C0.8 Task 0）：覆盖既有文档必须先验 owner；
        // 他人文档（含公共种子，他人不可覆盖）统一 E_NOT_FOUND；新 id 创建不受影响。
        const existing = await deps.repo.getDocumentById(docItem.id);
        if (!isOk(existing)) return formatBusinessErrorResponse(c, existing.error);
        if (existing.value && existing.value.userId !== userId) {
          return formatBusinessErrorResponse(
            c,
            new BusinessError('E_NOT_FOUND', '未找到指定的教材或文档', 'LEARNER_STATE')
          );
        }
        // AST 输入边界：分类后分流；非法/已退役形态直接拒绝，绝不 saveDocument。
        const astClass = classifyDocumentAstJson(docItem.astJson);
        if (astClass.kind === 'invalid') {
          return formatBusinessErrorResponse(
            c,
            new BusinessError(astClass.code, astClass.message, 'VALIDATION'),
            'saveDocument'
          );
        }
        // none / 已知非教材形：普通保存。
        const res = await deps.repo.saveDocument(docItem);
        if (!isOk(res)) return formatBusinessErrorResponse(c, res.error);
        return c.json(res.value);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'saveDocument');
      }
    }
  )
  .delete('/api/documents/:userId/:documentId', async (c) => {
    const userId = c.req.param('userId');
    const documentId = c.req.param('documentId');
    const res = await deps.repo.deleteDocument(documentId, userId);
    if (isOk(res)) return c.json({ success: true, documentId });
    return formatBusinessErrorResponse(c, res.error);
  })
  // 7. 课文批注与重点 (Annotations)
  .get('/api/annotations/:userId/:documentId', async (c) => {
    const userId = c.req.param('userId');
    const documentId = c.req.param('documentId');
    const res = await deps.repo.listAnnotations(documentId, userId);
    if (isOk(res)) return c.json(res.value);
    return formatBusinessErrorResponse(c, res.error);
  })
  .post(
    '/api/annotations/:userId',
    validator('json', (value) => value as Record<string, unknown>),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const body = c.req.valid('json');
        if (!body.documentId || !body.quote) {
          return formatBusinessErrorResponse(
            c,
            new BusinessError('E_INVALID_INPUT', '批注必须包含所属文档与划线摘录', 'VALIDATION')
          );
        }
        const annItem = {
          id: strField(body, 'id') || generateId('ann'),
          documentId: String(body.documentId),
          userId,
          kind: AnnotationKindSchema.safeParse(body.kind).success
            ? (body.kind as 'KEY_POINT' | 'VOCAB' | 'GRAMMAR' | 'EXAM_TRAP' | 'PARAPHRASE')
            : 'KEY_POINT',
          quote: String(body.quote),
          note: body.note ? String(body.note) : undefined,
          startOffset: Number(body.startOffset || 0),
          endOffset: Number(body.endOffset || 0),
          pageNumber: body.pageNumber ? Number(body.pageNumber) : undefined,
          createdBy: body.createdBy === 'AGENT' ? ('AGENT' as const) : ('USER' as const),
          flashcardId: strField(body, 'flashcardId'),
          createdAt: strField(body, 'createdAt') || new Date().toISOString(),
        };
        const res = await deps.repo.saveAnnotation(annItem);
        if (isOk(res)) return c.json(res.value);
        return formatBusinessErrorResponse(c, res.error);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'saveAnnotation');
      }
    }
  )
  .delete('/api/annotations/:userId/:annotationId', async (c) => {
    const userId = c.req.param('userId');
    const annotationId = c.req.param('annotationId');
    const res = await deps.repo.deleteAnnotation(annotationId, userId);
    if (isOk(res)) return c.json({ success: true, annotationId });
    return formatBusinessErrorResponse(c, res.error);
  })
  .post(
    '/api/annotations/:userId/:annotationId/to-card',
    validator('json', (value) => value as Record<string, unknown>),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const annotationId = c.req.param('annotationId');
        const body = c.req.valid('json');
        if (!body.front || !body.back) {
          return formatBusinessErrorResponse(
            c,
            new BusinessError('E_INVALID_INPUT', '转为生词卡必须提供正面词句与背面释义', 'VALIDATION')
          );
        }
        const res = await deps.repo.convertAnnotationToCard(annotationId, userId, {
          front: String(body.front),
          back: String(body.back),
          tag: body.tag ? String(body.tag) : '课文批注',
          pos: body.pos ? String(body.pos) : '重点词句',
          phonetic: body.phonetic ? String(body.phonetic) : undefined,
        });
        if (isOk(res)) return c.json(res.value);
        return formatBusinessErrorResponse(c, res.error);
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'convertAnnotationToCard');
      }
    }
  )
;
}
