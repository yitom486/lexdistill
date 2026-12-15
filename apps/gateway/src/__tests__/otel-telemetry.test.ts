import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SpanStatusCode } from '@opentelemetry/api';
import { getLogLevel, logger, setLogLevel } from '@lexdistill/shared';
import { createGateway } from '../bootstrap/create-gateway.js';
import { createTelemetryRuntime } from '../infrastructure/telemetry/otel-runtime.js';
import { SqliteTelemetryStore, deriveTelemetryDbPath } from '../infrastructure/telemetry/telemetry-store.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { createApp } from '../transport/http/create-app.js';

const cleanups: Array<() => Promise<void> | void> = [];

async function rmRetry(dir: string): Promise<void> {
  let last: unknown;
  for (let i = 0; i < 12; i++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, Math.min(20 * 2 ** i, 500)));
    }
  }
  throw last;
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

describe('Unified OpenTelemetry observability & isolated SQLite telemetry store', () => {
  it('propagates parent/child spans and automatically injects traceId/spanId into logger metadata', async () => {
    const telemetry = createTelemetryRuntime({ dbPath: ':memory:' });
    cleanups.push(() => telemetry.shutdown());

    const originalLevel = getLogLevel();
    const originalInfo = console.info;
    const infoCalls: unknown[][] = [];
    setLogLevel('info');
    console.info = (...args: unknown[]) => {
      infoCalls.push(args);
    };

    let rootTraceId = '';
    try {
      await telemetry.withSpan(
        'parent.operation',
        { attributes: { 'user.id': 'otel_u1' } },
        async (parentSpan) => {
          rootTraceId = parentSpan.spanContext().traceId;
          logger.info('inside-parent', { stage: 'start' });

          await telemetry.withSpan('child.operation', async (childSpan) => {
            childSpan.addEvent('child.checkpoint', { step: 1 });
            logger.info('inside-child');
          });
        },
      );

      await expect(
        telemetry.withSpan(
          'failing.operation',
          { attributes: { 'user.id': 'otel_u1' } },
          async () => {
            throw new Error('boom-otel');
          },
        ),
      ).rejects.toThrow('boom-otel');
    } finally {
      console.info = originalInfo;
      setLogLevel(originalLevel);
    }

    const waterfall = telemetry.store.getTraceWaterfall(rootTraceId, 'otel_u1');
    expect(waterfall).not.toBeNull();
    expect(waterfall!.spans).toHaveLength(2);
    const parent = waterfall!.spans.find((s) => s.name === 'parent.operation')!;
    const child = waterfall!.spans.find((s) => s.name === 'child.operation')!;
    expect(parent.parentSpanId).toBeNull();
    expect(child.parentSpanId).toBe(parent.spanId);
    expect(child.events[0]?.name).toBe('child.checkpoint');

    expect(infoCalls[0]).toEqual([
      'inside-parent',
      { traceId: parent.traceId, spanId: parent.spanId, stage: 'start' },
    ]);
    expect(infoCalls[1]).toEqual([
      'inside-child',
      { traceId: child.traceId, spanId: child.spanId },
    ]);

    const errors = telemetry.store.listTraces({ userId: 'otel_u1', status: 'error' });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.rootName).toBe('failing.operation');
    const errWaterfall = telemetry.store.getTraceWaterfall(errors[0]!.traceId, 'otel_u1')!;
    expect(errWaterfall.spans[0]?.statusCode).toBe(SpanStatusCode.ERROR);
    expect(errWaterfall.spans[0]?.statusMessage).toBe('boom-otel');
  });

  it('captures HTTP /api/* spans and enforces user isolation on /api/telemetry/:userId/traces', async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    const server = new GatewayServer(repo);
    cleanups.push(async () => {
      await server.telemetry.shutdown();
      repo.getRawDb().close();
    });
    const app = createApp({ repo, server, port: 0 });

    const res = await app.request('/api/documents/user_a/lessons');
    const traceId = res.headers.get('X-Trace-Id');
    expect(traceId).toBeTruthy();

    const listOwn = await app.request('/api/telemetry/user_a/traces');
    expect(listOwn.status).toBe(200);
    const bodyOwn = (await listOwn.json()) as { traces: Array<{ traceId: string; rootName: string }> };
    expect(bodyOwn.traces.some((t) => t.traceId === traceId && t.rootName === 'http.get')).toBe(true);

    const detailOwn = await app.request(`/api/telemetry/user_a/traces/${traceId}`);
    expect(detailOwn.status).toBe(200);

    const detailOther = await app.request(`/api/telemetry/user_b/traces/${traceId}`);
    expect(detailOther.status).toBe(400);
  });

  it('prunes old spans and timeline events automatically when crossing configured limits', () => {
    const store = new SqliteTelemetryStore(':memory:', {
      maxSpans: 15,
      maxTimelineEvents: 15,
      pruneEvery: 5,
    });
    cleanups.push(() => store.close());

    const spans = Array.from({ length: 30 }, (_, index) => ({
      traceId: `trace-${index}`,
      spanId: `span-${index}`,
      parentSpanId: null,
      name: 'test.prune',
      kind: 0,
      statusCode: 1,
      statusMessage: null,
      startTimeMs: 1000 + index,
      endTimeMs: 1001 + index,
      durationMs: 1,
      attributes: { 'user.id': 'u_prune' },
      events: [],
      resource: {},
      userId: 'u_prune',
    }));
    store.recordSpans(spans);

    for (let i = 0; i < 30; i++) {
      store.appendTimelineEvent({
        userId: 'u_prune',
        traceId: 't_prune',
        category: 'task',
        name: `step_${i}`,
      });
    }

    const counts = store.countRows();
    expect(counts.spans).toBeLessThanOrEqual(15);
    expect(counts.timelineEvents).toBeLessThanOrEqual(15);
  });

  it('physically separates lexdistill-telemetry.db from domain lexdistill.db via createGateway', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lexdistill-otel-db-'));
    const mainDb = join(dir, 'main.db');
    const expectedTelemetryDb = deriveTelemetryDbPath(mainDb);
    expect(expectedTelemetryDb).toBe(join(dir, 'main-telemetry.db'));

    const gw = await createGateway(mainDb);
    cleanups.push(async () => {
      await gw.server.telemetry.shutdown();
      gw.repo.getRawDb().close();
      await rmRetry(dir);
    });

    await gw.server.telemetry.withSpan('boot.smoke', { attributes: { 'user.id': 'u_disk' } }, async () => {});
    await gw.server.telemetry.forceFlush();

    expect(existsSync(expectedTelemetryDb)).toBe(true);
    expect(gw.repo.getRawDb().query("SELECT name FROM sqlite_master WHERE name IN ('textbook_import_events', 'otel_spans', 'otel_timeline_events')").all()).toEqual([]);

    const traces = gw.server.telemetry.store.listTraces({ userId: 'u_disk' });
    expect(traces.map((t) => t.rootName)).toContain('boot.smoke');
  });
});

it('keeps agent diagnostics local, bounded and optional even when storage fails', async () => {
  for (const enabled of [false, true]) {
    const runtime = createTelemetryRuntime({
      dbPath: ':memory:', agentTracing: enabled, storeOptions: { maxSpans: 10, pruneEvery: 1 },
    });
    let calls = 0;
    const run = () => runtime.withAgentSpan('ws.turn', async () => ++calls);
    try {
      for (let i = 1; i <= 20; i++) expect(await run()).toBe(i);
      expect(runtime.store.listTraces()).toHaveLength(enabled ? 10 : 0);
      runtime.store.recordSpans = () => { throw new Error('private'); };
      expect(await run()).toBe(21);
      expect(calls).toBe(21);
    } finally {
      await runtime.shutdown();
    }
    expect(await run()).toBe(22);
  }
});
