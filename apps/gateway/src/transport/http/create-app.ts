import { Hono } from 'hono';
import { createTtsRoutes } from './tts-routes.js';
import { cors } from 'hono/cors';
import { BusinessError } from '@lexdistill/shared';
import { formatBusinessErrorResponse } from '../../errors/http-error-handler.js';
import type { GatewayDeps } from '../../composition/gateway-deps.js';
import { createHealthRoutes } from './health-routes.js';
import { createTtsDefaultsRoutes } from './tts-defaults-routes.js';
import { createAgentRoutes } from './agent-routes.js';
import { createLearningCompatRoutes } from './learning-routes.js';
import { createDictionaryRoutes } from '../../modules/dictionary/http/public.js';
import {
  createCardFormatRoutes,
  createCardDraftRoutes,
  createMediaRoutes,
} from '../../modules/flashcards/http/public.js';
import { createLearningProgressRoutes } from '../../modules/learning-progress/http/public.js';
import {
  createPracticeRoutes,
  createAnswerRoutes,
  createTextbookPracticeRoutes,
  createBankGradingRoutes,
  createPlacementRoutes,
} from '../../modules/practice/http/public.js';
import { createReviewRoutes } from '../../modules/review/http/public.js';
import {
  createLibraryRoutes,
  createDocumentImportRoutes,
  createTextbookQuizRoutes,
  createPdfImportRoutes,
} from '../../modules/library/http/public.js';
import { createCurriculumRoutes } from '../../modules/curriculum/http/public.js';
import { createGenerationRoutes } from '../../modules/question-generation/http/generation-routes.js';
import { createTelemetryRoutes } from './telemetry-routes.js';
import { SpanKind, SpanStatusCode } from '../../infrastructure/telemetry/otel-runtime.js';

function extractHttpUserId(path: string): string | undefined {
  const genMatch = path.match(/^\/api\/generation\/tasks\/([^/?#]+)/);
  if (genMatch?.[1]) {
    try { return decodeURIComponent(genMatch[1]); } catch { return genMatch[1]; }
  }
  const domainMatch = path.match(
    /^\/api\/(?:documents|practice|textbook-practice|learning-progress|curriculum|review|flashcards|cards|media|telemetry)\/([^/?#]+)/,
  );
  if (domainMatch?.[1]) {
    try { return decodeURIComponent(domainMatch[1]); } catch { return domainMatch[1]; }
  }
  return undefined;
}

/**
 * 应用构建工厂（G2）：只组装路由，不创建 DB/Adapter/监听。
 * import 本模块不会打开真实数据库（依赖由调用方注入）。
 * 各域子应用经 Hono `.route('/', ...)` 挂载，完整保留路径与 RPC 类型。
 */
export function createApp(deps: GatewayDeps) {
  return new Hono()
    // TTS Studio 使用由服务决定的凭证头，预检只在本路由反映请求头。
    .use('/api/tts-studio/*', cors({ origin: '*', allowMethods: ['GET', 'POST', 'OPTIONS'] }))
    .use(
      '*',
      cors({
        origin: '*',
        allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Authorization', 'X-Textbook-Trace'],
      }),
    )
    .use('/api/*', async (c, next) => {
      const telemetry = deps.server?.telemetry;
      if (!telemetry) {
        await next();
        return;
      }
      const userId = extractHttpUserId(c.req.path);
      return telemetry.withSpan(
        `http.${c.req.method.toLowerCase()}`,
        {
          kind: SpanKind.SERVER,
          attributes: {
            'http.method': c.req.method,
            'http.target': c.req.path,
            ...(userId ? { 'user.id': userId } : {}),
          },
        },
        async (span) => {
          c.header('X-Trace-Id', span.spanContext().traceId);
          await next();
          span.setAttribute('http.status_code', c.res.status);
          if (c.res.status >= 500) {
            span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${c.res.status}` });
          }
        },
      );
    })
    .onError((err, c) => {
      console.error('[Gateway Hono onError]', err);
      return formatBusinessErrorResponse(c, err, 'HONO_UNCAUGHT');
    })
    .notFound((c) => {
      return formatBusinessErrorResponse(
        c,
        new BusinessError('E_NOT_FOUND', '请求的 API 资源不存在或已被迁移。', 'ROUTING'),
        'HONO_NOT_FOUND',
      );
    })
    .route('/', createHealthRoutes(deps))
    .route('/', createTelemetryRoutes(deps))
    .route('/', createTtsDefaultsRoutes())
    .route('/', createAgentRoutes(deps))
    .route('/', createDictionaryRoutes(deps))
    .route('/', createCardFormatRoutes(deps))
    .route('/', createCardDraftRoutes(deps))
    .route('/', createMediaRoutes(deps))
    .route('/', createLearningProgressRoutes(deps))
    .route('/', createPracticeRoutes(deps))
    .route('/', createAnswerRoutes(deps))
    .route('/', createTextbookPracticeRoutes(deps))
    .route('/', createBankGradingRoutes(deps))
    .route('/', createPlacementRoutes(deps))
    .route('/', createReviewRoutes(deps))
    .route('/', createLibraryRoutes(deps))
    .route('/', createDocumentImportRoutes(deps))
    .route('/', createTextbookQuizRoutes(deps))
    .route('/', createPdfImportRoutes(deps))
    .route('/', createCurriculumRoutes(deps))
    .route('/', createGenerationRoutes(deps))
    .route('/', createTtsRoutes())
    .route('/', createLearningCompatRoutes(deps));
}

export type CreatedApp = ReturnType<typeof createApp>;
