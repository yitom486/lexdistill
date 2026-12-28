import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { ImportEventSchema, type ImportEvent, type ImportEventInput, type ImportEventQuery } from '@lexdistill/document-model';
import { BusinessError, ok, err, nowIso, translateToBusinessError, logger, type Result } from '@lexdistill/shared';

export interface TelemetrySpanEventRecord {
  name: string;
  timeMs: number;
  attributes: Record<string, unknown>;
}

export interface TelemetrySpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: number;
  statusCode: number;
  statusMessage: string | null;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
  attributes: Record<string, unknown>;
  events: TelemetrySpanEventRecord[];
  resource: Record<string, unknown>;
  userId: string | null;
}

export interface TelemetryTraceSummary {
  traceId: string;
  rootName: string;
  userId: string | null;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
  spanCount: number;
  errorCount: number;
}

export interface TelemetryTraceDetail {
  traceId: string;
  spans: TelemetrySpanRecord[];
  events: ImportEvent[];
}

export interface TelemetryStoreOptions {
  /** 最大保留 Span 条数（超出后滚动清理最旧记录，默认 20,000） */
  maxSpans?: number;
  /** 最大保留时间线事件条数（超出后滚动清理最旧记录，默认 50,000） */
  maxTimelineEvents?: number;
  /** 每累计写入多少次触发一次滚动裁剪（默认 200） */
  pruneEvery?: number;
}

const DEFAULT_MAX_SPANS = 20_000;
const DEFAULT_MAX_TIMELINE_EVENTS = 50_000;
const DEFAULT_PRUNE_EVERY = 200;

/** 与 `/api/documents/:userId/textbook-imports/:traceId` 保持一致：列表只内联失败类事件详情 */
const TIMELINE_INLINE_DETAIL_NAMES = new Set(['failed', 'error', 'rejected']);

/**
 * 由主业务库路径推导独立遥测库路径（`lexdistill.db` -> `lexdistill-telemetry.db`）。
 * 内存库保持 `:memory:`，显式 `LEXDISTILL_TELEMETRY_DB` 优先生效。
 */
export function deriveTelemetryDbPath(
  mainDbPath: string,
  explicitOverride: string | undefined = process.env.LEXDISTILL_TELEMETRY_DB,
): string {
  if (explicitOverride && explicitOverride.trim()) return explicitOverride.trim();
  if (!mainDbPath || mainDbPath === ':memory:') return ':memory:';
  if (mainDbPath.endsWith('.db')) return `${mainDbPath.slice(0, -3)}-telemetry.db`;
  return `${mainDbPath}-telemetry.db`;
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseEventsSafe(raw: string): TelemetrySpanEventRecord[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as TelemetrySpanEventRecord[]) : [];
  } catch {
    return [];
  }
}

interface RawTimelineRow {
  sequence: number;
  userId: string;
  traceId: string;
  documentId: string | null;
  jobId: string | null;
  nodeId: string | null;
  sessionId: string | null;
  threadId: string | null;
  attemptId: string | null;
  callId: string | null;
  category: string;
  name: string;
  occurredAt: string;
  detailJson: string;
}

interface RawSpanRow {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: number;
  statusCode: number;
  statusMessage: string | null;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
  attributesJson: string;
  eventsJson: string;
  resourceJson: string;
  userId: string | null;
}

export interface TelemetryTimelineStore {
  appendTimelineEvent(input: ImportEventInput): Result<ImportEvent, BusinessError> | Promise<Result<ImportEvent, BusinessError>>;
  listTimelineEvents(query: ImportEventQuery): Result<ImportEvent[], BusinessError> | Promise<Result<ImportEvent[], BusinessError>>;
  getTimelineEvent(userId: string, traceId: string, sequence: number): Result<ImportEvent | null, BusinessError> | Promise<Result<ImportEvent | null, BusinessError>>;
}

/**
 * 隔离式 OpenTelemetry SQLite 遥测库（`lexdistill-telemetry.db`）。
 *
 * 与学习资产主库 `lexdistill.db` 物理分离：
 * - 遥测写入失败只记告警，绝不回滚或污染任何业务事务；
 * - 统一承载 OTel Span 瀑布与细粒度时间线事件（教材导入等），并自动滚动裁剪。
 */
export class SqliteTelemetryStore implements TelemetryTimelineStore {
  private readonly db: Database;
  private readonly isMemory: boolean;
  private readonly maxSpans: number;
  private readonly maxTimelineEvents: number;
  private readonly pruneEvery: number;
  private writeCount = 0;
  private closed = false;

  constructor(dbPath: string = ':memory:', options: TelemetryStoreOptions = {}) {
    this.isMemory = dbPath === ':memory:';
    this.maxSpans = Math.max(10, options.maxSpans ?? DEFAULT_MAX_SPANS);
    this.maxTimelineEvents = Math.max(10, options.maxTimelineEvents ?? DEFAULT_MAX_TIMELINE_EVENTS);
    this.pruneEvery = Math.max(1, options.pruneEvery ?? DEFAULT_PRUNE_EVERY);

    if (!this.isMemory) {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    if (!this.isMemory) {
      this.db.run('PRAGMA journal_mode = WAL;');
    }
    this.db.run('PRAGMA busy_timeout = 3000;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS otel_spans (
        trace_id TEXT NOT NULL,
        span_id TEXT NOT NULL,
        parent_span_id TEXT,
        name TEXT NOT NULL,
        kind INTEGER NOT NULL,
        status_code INTEGER NOT NULL,
        status_message TEXT,
        start_time_ms REAL NOT NULL,
        end_time_ms REAL NOT NULL,
        duration_ms REAL NOT NULL,
        attributes_json TEXT NOT NULL,
        events_json TEXT NOT NULL,
        resource_json TEXT NOT NULL,
        user_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (trace_id, span_id)
      );
      CREATE INDEX IF NOT EXISTS idx_otel_spans_time
        ON otel_spans(start_time_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_otel_spans_user_time
        ON otel_spans(user_id, start_time_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_otel_spans_name_time
        ON otel_spans(name, start_time_ms DESC);

      CREATE TABLE IF NOT EXISTS otel_timeline_events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        trace_id TEXT NOT NULL,
        document_id TEXT,
        job_id TEXT,
        node_id TEXT,
        session_id TEXT,
        thread_id TEXT,
        attempt_id TEXT,
        call_id TEXT,
        category TEXT NOT NULL,
        name TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        detail_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_otel_timeline_events_trace
        ON otel_timeline_events(user_id, trace_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_otel_timeline_events_document
        ON otel_timeline_events(user_id, document_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_otel_timeline_events_time
        ON otel_timeline_events(occurred_at);
    `);
  }

  public recordSpans(spans: readonly TelemetrySpanRecord[]): void {
    if (this.closed || spans.length === 0) return;
    try {
      const insert = this.db.prepare(`
        INSERT OR REPLACE INTO otel_spans (
          trace_id, span_id, parent_span_id, name, kind,
          status_code, status_message, start_time_ms, end_time_ms, duration_ms,
          attributes_json, events_json, resource_json, user_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const now = nowIso();
      const tx = this.db.transaction((batch: readonly TelemetrySpanRecord[]) => {
        for (const span of batch) {
          insert.run(
            span.traceId,
            span.spanId,
            span.parentSpanId,
            span.name,
            span.kind,
            span.statusCode,
            span.statusMessage,
            span.startTimeMs,
            span.endTimeMs,
            span.durationMs,
            JSON.stringify(span.attributes ?? {}),
            JSON.stringify(span.events ?? []),
            JSON.stringify(span.resource ?? {}),
            span.userId,
            now,
          );
        }
      });
      tx(spans);
      this.writeCount += spans.length;
      this.maybePrune();
    } catch (cause) {
      logger.warn('OTel span persistence skipped', { cause: String(cause) });
    }
  }

  public appendTimelineEvent(input: ImportEventInput): Result<ImportEvent, BusinessError> {
    if (this.closed) {
      return err(new BusinessError('E_TELEMETRY_CLOSED', '遥测存储已关闭', 'DATABASE'));
    }
    try {
      const occurredAt = input.occurredAt ?? nowIso();
      const row = this.db.query<RawTimelineRow, [
        string, string, string | null, string | null, string | null,
        string | null, string | null, string | null, string | null,
        string, string, string, string,
      ]>(`
        INSERT INTO otel_timeline_events (
          user_id, trace_id, document_id, job_id, node_id,
          session_id, thread_id, attempt_id, call_id,
          category, name, occurred_at, detail_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING
          sequence,
          user_id AS userId,
          trace_id AS traceId,
          document_id AS documentId,
          job_id AS jobId,
          node_id AS nodeId,
          session_id AS sessionId,
          thread_id AS threadId,
          attempt_id AS attemptId,
          call_id AS callId,
          category,
          name,
          occurred_at AS occurredAt,
          detail_json AS detailJson
      `).get(
        input.userId,
        input.traceId,
        input.documentId ?? null,
        input.jobId ?? null,
        input.nodeId ?? null,
        input.sessionId ?? null,
        input.threadId ?? null,
        input.attemptId ?? null,
        input.callId ?? null,
        input.category,
        input.name,
        occurredAt,
        JSON.stringify(input.detail ?? null),
      )!;
      this.writeCount += 1;
      this.maybePrune();
      return ok(ImportEventSchema.parse({ ...row, detail: input.detail ?? null }));
    } catch (cause) {
      return err(translateToBusinessError(cause, {
        category: 'DATABASE',
        fallbackMessage: '导入监视记录保存失败，记录可能不完整',
      }));
    }
  }

  public listTimelineEvents(query: ImportEventQuery): Result<ImportEvent[], BusinessError> {
    if (this.closed) {
      return err(new BusinessError('E_TELEMETRY_CLOSED', '遥测存储已关闭', 'DATABASE'));
    }
    try {
      const rows = this.db.query<RawTimelineRow, [string, string, number, number]>(`
        SELECT
          sequence,
          user_id AS userId,
          trace_id AS traceId,
          document_id AS documentId,
          job_id AS jobId,
          node_id AS nodeId,
          session_id AS sessionId,
          thread_id AS threadId,
          attempt_id AS attemptId,
          call_id AS callId,
          category,
          name,
          occurred_at AS occurredAt,
          detail_json AS detailJson
        FROM otel_timeline_events
        WHERE user_id = ? AND trace_id = ? AND sequence > ?
        ORDER BY sequence ASC
        LIMIT ?
      `).all(query.userId, query.traceId, query.after ?? 0, query.limit ?? 200);

      // 列表保持轻量：只带失败类事件的详情（无详情时不放键：调用方以 `'detail' in event` 区分）
      return ok(rows.map((row) => {
        const { detailJson, ...rest } = row;
        return ImportEventSchema.parse(
          TIMELINE_INLINE_DETAIL_NAMES.has(row.name)
            ? { ...rest, detail: JSON.parse(detailJson) as unknown }
            : rest,
        );
      }));
    } catch (cause) {
      return err(translateToBusinessError(cause, {
        category: 'DATABASE',
        fallbackMessage: '无法读取本次导入记录',
      }));
    }
  }

  public getTimelineEvent(
    userId: string,
    traceId: string,
    sequence: number,
  ): Result<ImportEvent | null, BusinessError> {
    if (this.closed) {
      return err(new BusinessError('E_TELEMETRY_CLOSED', '遥测存储已关闭', 'DATABASE'));
    }
    try {
      const row = this.db.query<RawTimelineRow, [string, string, number]>(`
        SELECT
          sequence,
          user_id AS userId,
          trace_id AS traceId,
          document_id AS documentId,
          job_id AS jobId,
          node_id AS nodeId,
          session_id AS sessionId,
          thread_id AS threadId,
          attempt_id AS attemptId,
          call_id AS callId,
          category,
          name,
          occurred_at AS occurredAt,
          detail_json AS detailJson
        FROM otel_timeline_events
        WHERE user_id = ? AND trace_id = ? AND sequence = ?
      `).get(userId, traceId, sequence);
      if (!row) return ok(null);
      const { detailJson, ...rest } = row;
      return ok(ImportEventSchema.parse({ ...rest, detail: JSON.parse(detailJson) as unknown }));
    } catch (cause) {
      return err(translateToBusinessError(cause, {
        category: 'DATABASE',
        fallbackMessage: '无法读取交互详情',
      }));
    }
  }

  public listTraces(query: {
    userId?: string;
    namePrefix?: string;
    status?: 'ok' | 'error';
    limit?: number;
  } = {}): TelemetryTraceSummary[] {
    if (this.closed) return [];
    const limit = Math.max(1, Math.min(200, query.limit ?? 50));
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (query.userId) {
      where.push('user_id = ?');
      params.push(query.userId);
    }
    if (query.namePrefix) {
      where.push('name LIKE ?');
      params.push(`${query.namePrefix}%`);
    }
    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const havingClause = query.status === 'error'
      ? 'HAVING errorCount > 0'
      : query.status === 'ok'
        ? 'HAVING errorCount = 0'
        : '';

    const rows = this.db.query<{
      traceId: string;
      rootName: string;
      userId: string | null;
      startTimeMs: number;
      endTimeMs: number;
      spanCount: number;
      errorCount: number;
    }, Array<string | number>>(`
      SELECT
        trace_id AS traceId,
        COALESCE(
          MAX(CASE WHEN parent_span_id IS NULL THEN name END),
          MIN(name)
        ) AS rootName,
        MAX(user_id) AS userId,
        MIN(start_time_ms) AS startTimeMs,
        MAX(end_time_ms) AS endTimeMs,
        COUNT(*) AS spanCount,
        SUM(CASE WHEN status_code = 2 THEN 1 ELSE 0 END) AS errorCount
      FROM otel_spans
      ${whereClause}
      GROUP BY trace_id
      ${havingClause}
      ORDER BY startTimeMs DESC
      LIMIT ?
    `).all(...params, limit);

    return rows.map((row) => ({
      traceId: row.traceId,
      rootName: row.rootName,
      userId: row.userId,
      startTimeMs: row.startTimeMs,
      endTimeMs: row.endTimeMs,
      durationMs: Math.max(0, row.endTimeMs - row.startTimeMs),
      spanCount: row.spanCount,
      errorCount: row.errorCount,
    }));
  }

  public getTraceWaterfall(traceId: string, userId?: string): TelemetryTraceDetail | null {
    if (this.closed) return null;
    const rawSpans = this.db.query<RawSpanRow, [string]>(`
      SELECT
        trace_id AS traceId,
        span_id AS spanId,
        parent_span_id AS parentSpanId,
        name,
        kind,
        status_code AS statusCode,
        status_message AS statusMessage,
        start_time_ms AS startTimeMs,
        end_time_ms AS endTimeMs,
        duration_ms AS durationMs,
        attributes_json AS attributesJson,
        events_json AS eventsJson,
        resource_json AS resourceJson,
        user_id AS userId
      FROM otel_spans
      WHERE trace_id = ?
      ORDER BY start_time_ms ASC
    `).all(traceId);

    const spans: TelemetrySpanRecord[] = rawSpans.map((row) => ({
      traceId: row.traceId,
      spanId: row.spanId,
      parentSpanId: row.parentSpanId,
      name: row.name,
      kind: row.kind,
      statusCode: row.statusCode,
      statusMessage: row.statusMessage,
      startTimeMs: row.startTimeMs,
      endTimeMs: row.endTimeMs,
      durationMs: row.durationMs,
      attributes: parseJsonSafe(row.attributesJson),
      events: parseEventsSafe(row.eventsJson),
      resource: parseJsonSafe(row.resourceJson),
      userId: row.userId,
    }));

    const eventsRes = userId
      ? this.listTimelineEvents({ userId, traceId, after: 0, limit: 200 })
      : ok([]);
    const events = eventsRes.ok ? eventsRes.value : [];

    if (spans.length === 0 && events.length === 0) return null;
    if (userId) {
      const ownsSpan = spans.some((span) => span.userId === userId);
      const ownsEvent = events.length > 0;
      if (!ownsSpan && !ownsEvent) return null;
    }

    return { traceId, spans, events };
  }

  public prune(): void {
    if (this.closed) return;
    try {
      this.db.query(`
        DELETE FROM otel_spans
        WHERE rowid NOT IN (
          SELECT rowid FROM otel_spans ORDER BY start_time_ms DESC LIMIT ?
        )
      `).run(this.maxSpans);
      this.db.query(`
        DELETE FROM otel_timeline_events
        WHERE sequence NOT IN (
          SELECT sequence FROM otel_timeline_events ORDER BY sequence DESC LIMIT ?
        )
      `).run(this.maxTimelineEvents);
    } catch (cause) {
      logger.warn('OTel telemetry prune failed', { cause: String(cause) });
    }
  }

  private maybePrune(): void {
    if (this.writeCount >= this.pruneEvery) {
      this.writeCount = 0;
      this.prune();
    }
  }

  public countRows(): { spans: number; timelineEvents: number } {
    if (this.closed) return { spans: 0, timelineEvents: 0 };
    const s = this.db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM otel_spans').get()?.c ?? 0;
    const e = this.db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM otel_timeline_events').get()?.c ?? 0;
    return { spans: s, timelineEvents: e };
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (!this.isMemory) {
        this.db.run('PRAGMA wal_checkpoint(TRUNCATE);');
      }
    } catch {
      /* ignore */
    }
    this.db.close();
  }
}
