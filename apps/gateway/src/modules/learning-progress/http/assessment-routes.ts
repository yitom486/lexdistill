import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { bodyLimit } from 'hono/body-limit';
import { PdfExamSourceSchema, PdfExamPreviewSchema, PdfExamRequestSchema } from '@lexdistill/protocol';
import { previewExam } from '../application/pdf-exam-preview.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { CoachPreviews } from '../application/coach-previews.js';
import { FocusPreviewSchema, FocusTargetSchema, AssessmentModelRequestSchema, CoachRequestSchema, CoachPreviewRequestSchema, CoachPreviewSchema, CoachRevokeSchema } from '@lexdistill/protocol';
import { modelHost } from './assessment-model.js';
import { readAssessmentSource } from '../assessment/source.js';
import { ArchiveMaterialSchema, AssessmentSourceSchema, ReadingMaterialSchema, EvidenceChangeSchema, ReviewQuestionSchema, GenerateQuestionsSchema, AssessmentSyllabusSchema, QuestionFileSchema, CommitFileSchema, AnswerAssessmentSchema, OpenAssessmentSchema, TargetLanguageSchema } from '@lexdistill/protocol';
import { BusinessError } from '@lexdistill/shared';
import { formatBusinessErrorResponse } from '../../../errors/http-error-handler.js';
import type { RouteDeps } from '../../../composition/gateway-deps.js';
import { invalid } from '../assessment/item-versions.js';

type Dependencies = RouteDeps<'assessment'>;

async function body<T>(c: Context, schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
  const result = schema.safeParse(await c.req.json().catch(() => null));
  if (!result.success) invalid('试卷参数无效，请检查题目和作答内容。');
  return result.data;
}

export function createAssessmentRoutes(deps: Dependencies) {
  function session(c: Context) {
    const userId = c.req.param('userId');
    const lang = TargetLanguageSchema.safeParse(c.req.param('lang'));
    if (!lang.success || !userId || !userId.trim() || userId.length > 200) invalid('请检查学员和学习语种。');
    return deps.repo.assessment(userId, lang.data);
  }
  const app = new Hono();
  const previews = new CoachPreviews();
  const pdfLimit = bodyLimit({ maxSize: 23 * 1024 * 1024, onError: c =>
    formatBusinessErrorResponse(c, new BusinessError('E_TOO_LARGE', 'PDF 试卷过大，请拆分为 16 MiB 以内。', 'VALIDATION')) });
  app.use('*', (c,next) => /\/pdf-(preview|exam)$/.test(c.req.path) ? pdfLimit(c,next) : bodyLimit({ maxSize: 3 * 1024 * 1024, onError: c =>
    formatBusinessErrorResponse(c, new BusinessError('E_TOO_LARGE', '题库文件过大，请拆分为 1 MiB 以内。', 'VALIDATION')) })(c,next));
  app.onError((err, c) => formatBusinessErrorResponse(c, err instanceof BusinessError ? err
    : new BusinessError('E_ASSESSMENT_STORAGE', '读取或保存试卷失败，请重新打开核对。', 'DATABASE', true)));
  return app
    .post('/:userId/:lang/pdf-preview', async c => {
      const service = session(c);
      const local = await previewExam(await body(c, PdfExamSourceSchema), c.req.raw.signal);
      const packet = PdfExamRequestSchema.shape.packet.parse(local.packet);
      const progress = service.pdfProgress(packet, local.totalPages);
      const grant = previews.issue(service.requestKey('pdf-exam'), evidenceHash(packet));
      return c.json(PdfExamPreviewSchema.parse({ userId:c.req.param('userId'), language:c.req.param('lang'), packet, progress, ...grant }));
    })
    .post('/:userId/:lang/pdf-exam', async c => {
      const service = session(c);
      const input = await body(c, PdfExamRequestSchema);
      return c.json(await deps.server.assessmentTurns.run(service.requestKey(input.requestId), c.req.raw.signal,
        signal => service.recognizeExam(input, modelHost(deps.server, signal, deps.pdfImportAdapter),
          () => previews.take(service.requestKey('pdf-exam'), input.token))));
    })
    .post('/:userId/:lang/focus-preview', async c => {
      const service = session(c);
      const focus = await body(c, FocusTargetSchema);
      const { context, revision } = await service.previewFocus(focus);
      const preview = previews.issue(service.requestKey('focus'), revision);
      return c.json(FocusPreviewSchema.parse({
        userId: c.req.param('userId'), language: c.req.param('lang'), focus, context, ...preview,
      }));
    })
    .post('/:userId/:lang/focus-revoke', async c => {
      const service = session(c);
      const { token } = await body(c, CoachRevokeSchema);
      return c.json({ revoked: previews.revoke(service.requestKey('focus'), token) });
    })
    .post('/:userId/:lang/coach-preview', async c => {
      const service = session(c);
      const { paperId } = await body(c, CoachPreviewRequestSchema);
      const { context, revision } = await service.previewCoach(paperId);
      const preview = previews.issue(service.requestKey('coach'), revision);
      return c.json(CoachPreviewSchema.parse({
        userId: c.req.param('userId'), language: c.req.param('lang'), paperId, context, ...preview,
      }));
    })
    .post('/:userId/:lang/coach-revoke', async c => {
      const service = session(c);
      const { token } = await body(c, CoachRevokeSchema);
      return c.json({ revoked: previews.revoke(service.requestKey('coach'), token) });
    })
    .post('/:userId/:lang/coach', async c => {
      const service = session(c);
      const request = await body(c, CoachRequestSchema);
      const revision = previews.take(service.requestKey('coach'), request.token);
      return c.json(await deps.server.assessmentTurns.run(service.requestKey(request.requestId), c.req.raw.signal,
        signal => service.coach(request, revision, modelHost(deps.server, signal))));
    })
    .post('/:userId/:lang/blind-check', async c => {
      const service = session(c);
      const request = await body(c, AssessmentModelRequestSchema);
      return c.json(await deps.server.assessmentTurns.run(service.requestKey(request.requestId), c.req.raw.signal,
        signal => service.blindCheck(request, modelHost(deps.server, signal))));
    })
    .get('/:userId/:lang/pending', c => c.json(session(c).pending()))
    .post('/:userId/:lang/review', async c => c.json(session(c).review(await body(c, ReviewQuestionSchema))))
    .post('/:userId/:lang/materials', async c => c.json(session(c).archive(await body(c, ArchiveMaterialSchema))))
    .get('/:userId/:lang/materials', c => c.json(session(c).archivedCatalog()))
    .get('/:userId/:lang/materials/:id', c => c.json(session(c).archivedMaterial(c.req.param('id'))))
    .post('/:userId/:lang/material/preview', async c => c.json(session(c).previewMaterial(await body(c, ReadingMaterialSchema))))
    .post('/:userId/:lang/generate', async c => {
      const service = session(c);
      const request = await body(c, GenerateQuestionsSchema);
      const revision = 'focus' in request ? previews.take(service.requestKey('focus'), request.token) : undefined;
      return c.json(await deps.server.assessmentTurns.run(service.requestKey(request.requestId), c.req.raw.signal,
        signal => service.generate(request, modelHost(deps.server, signal), revision)));
    })
    .get('/:userId/:lang/model-requests/:id', c => c.json(session(c).status(c.req.param('id'))))
    .post('/:userId/:lang/model-requests/:id/cancel', async c => {
      const service = session(c);
      const id = c.req.param('id');
      await deps.server.assessmentTurns.cancel(service.requestKey(id));
      return c.json(service.status(id));
    })
    .post('/:userId/:lang/coverage', async c => c.json(session(c).coverage(await body(c, AssessmentSyllabusSchema))))
    .get('/:userId/:lang/today-practice', c => c.json(session(c).todayPractice()))
    .get('/:userId/:lang/next-practice', c => c.json(session(c).nextPractice()))
    .get('/:userId/:lang/library', c => c.json(session(c).library()))
    .post('/:userId/:lang/import/source', async c => {
      session(c);
      return c.json(await readAssessmentSource(await body(c, AssessmentSourceSchema), c.req.raw.signal));
    })
    .post('/:userId/:lang/import/preview', async c => c.json(session(c).preview(await body(c, QuestionFileSchema))))
    .post('/:userId/:lang/import/commit', async c => {
      const { token, ...file } = await body(c, CommitFileSchema);
      return c.json(session(c).commit(file, token));
    })
    .get('/:userId/:lang/profile', c => c.json(session(c).profile()))
    .get('/:userId/:lang/papers', c => c.json(session(c).list()))
    .post('/:userId/:lang/papers', async c => c.json(session(c).open(await body(c, OpenAssessmentSchema))))
    .get('/:userId/:lang/papers/:id', c => c.json(session(c).read(c.req.param('id'))))
    .post('/:userId/:lang/papers/:id/evidence', async c =>
      c.json(session(c).change(c.req.param('id'), await body(c, EvidenceChangeSchema))))
    .post('/:userId/:lang/papers/:id/:action', async c => {
      const action = c.req.param('action');
      if (action !== 'draft' && action !== 'submit') invalid('未知的答卷操作。');
      return c.json(await session(c).answer(c.req.param('id'), await body(c, AnswerAssessmentSchema), action));
    });
}
