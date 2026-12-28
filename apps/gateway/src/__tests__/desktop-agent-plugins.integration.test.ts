import { describe, it, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpAgentSession } from '@lexdistill/agent-runtime';
import { ok } from '@lexdistill/shared';
import { AcpAdapterPool } from '../infrastructure/acp/acp-adapter-pool.js';
import { runIsolatedText } from '../infrastructure/acp/isolated-text.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';

const host = process.env.LEXDISTILL_TEST_NATIVE_HOST;
const peer = process.env.LEXDISTILL_ACP_TEST_AGENT;
const profile = { sessionId: 'chat', userId: 'fixture', ephemeral: false };
const routes = [
  ['gemini', 'gemini', '--acp'],
  ['copilot', 'copilot', '--acp --stdio'],
  ['opencode', 'opencode', 'acp'],
  ['opencode-v2', 'npx', '-y @opencode/cli acp'],
  ['claude', 'bunx', '-y @agentclientprotocol/claude-agent-acp@latest'],
] as const;
async function withPeer(
  mode: string,
  id: string,
  test: (pool: AcpAdapterPool, log: (s: string) => string) => Promise<void>,
) {
  if (!host || !peer) throw new Error('Run the native Agent gate');
  const dir = mkdtempSync(join(tmpdir(), 'lexdistill-acp-'));
  const pool = new AcpAdapterPool({
    bridge: new SessionToolBridge({
      execute: async () => ok(null),
      resolveBaseUrl: () => 'http://127.0.0.1:9',
    }),
    workspaceRoot: dir,
    createClient: async () => {
      throw new Error('unexpected SDK fallback');
    },
  });
  try {
    for (const [runtime, exe] of routes)
      if (runtime === id)
        writeFileSync(
          join(dir, exe),
          '#!/bin/sh\n' +
            'printf "%s\\n" "$*" "$OPENCODE_CLIENT" "$OPENCODE_ENABLE_QUESTION_TOOL" "$HTTP_PROXY" > "$HOME/args"\n' +
            'exec "$FIXTURE" "$HOME" "$CASE"\n',
          { mode: 0o700 },
        );
    pool.attachNativeHost(host, {
      PATH: dir,
      HOME: dir,
      ACP_DATA_DIR: dir,
      FIXTURE: peer,
      CASE: mode,
      HTTP_PROXY: 'http://unused.invalid:9',
    });
    await test(pool, (s) => readFileSync(join(dir, s), 'utf8'));
  } finally {
    try {
      await pool.closeAll();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

describe.skipIf(!host && !peer)('Desktop ACP plugins with the official test agent', () => {
  for (const [id, , args] of routes)
    it(
      'launches the registered ' + id + ' command and excludes replay, private thoughts and foreign chunks',
      () =>
        withPeer('basic', id, async (pool, log) => {
          const adapter = pool.get(id);
          const opened = await adapter.createSession(profile);
          if (!opened.ok) throw opened.error;
          expect(opened.value.threadId).toBe('fixture-1');
          expect(log('args').split('\n').slice(0, 4)).toEqual([
            args,
            ...(id.startsWith('opencode') ? ['acp', 'false'] : ['', '']),
            '',
          ]);
          const stream = await Array.fromAsync(opened.value.send({ message: 'ok' }));
          expect(stream).toEqual([
            { type: 'TEXT_DELTA', delta: '你好' },
            { type: 'TEXT_DELTA', delta: 'ok' },
            { type: 'COMPLETED', finalOutput: '你好ok' },
          ]);
          expect((await opened.value.close()).ok).toBeTrue();
          const resume = await adapter.createSession({
            ...profile,
            resumeThreadId: 'fixture-1',
            restorePolicy: 'restore-only',
          });
          if (!resume.ok) throw resume.error;
          const it = resume.value.send({ message: 'hold' })[Symbol.asyncIterator]();
          expect((await it.next()).value).toEqual({ type: 'TEXT_DELTA', delta: 'ready' });
          expect((await resume.value.interrupt()).ok).toBeTrue();
          expect((await it.next()).done).toBeTrue();
          expect((await resume.value.close()).ok).toBeTrue();
          expect(log('events').match(/session\/new/g)).toHaveLength(1);
          expect(log('events')).toContain('session/load');
          expect(log('events')).toContain('session/cancel');
        }),
      20000,
    );

  it('uses the official launcher hooks and saved proxy settings in an isolated home', async () => {
    if (!host || !peer) throw new Error('Missing native Agent fixtures');
    const dir = mkdtempSync(join(tmpdir(), 'lexdistill-plugins-'));
    try {
      const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'fixtures/plugin-commands.ts')], {
        cwd: dir,
        env: {
          HOME: dir,
          PATH: dir,
          ACP_DATA_DIR: join(dir, 'profile'),
          NODE_ENV: 'test',
          HOST: host,
          FIXTURE: peer,
          http_proxy: 'http://unused.invalid:9',
        },
        stdout: 'ignore',
        stderr: 'pipe',
        timeout: 20000,
      });
      const errors = await new Response(proc.stderr).text();
      expect(await proc.exited, errors.slice(-800)).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25000);

  it(
    'checks refreshed model settings, live usage and private event suppression',
    () =>
      withPeer('controls', 'gemini', async (pool, log) => {
        const result = await pool.getRuntimeOptions('gemini', { model: 'big' });
        expect(result).toMatchObject({
          efforts: ['high'],
          models: [{ value: 'small' }, { value: 'big' }],
          audioPromptSupport: 'unsupported',
        });
        const opened = await pool.get('gemini').createSession({ ...profile, model: 'big', effort: 'high' });
        if (!opened.ok) throw opened.error;
        const session = opened.value;
        if (!(session instanceof AcpAgentSession)) throw new Error('not ACP');
        const events = await Array.fromAsync(session.send({ message: 'timeline' }));
        expect(events.at(-1)).toEqual({ type: 'COMPLETED', finalOutput: 'public reply' });
        expect(JSON.stringify(events)).not.toMatch(/secret|hidden|private/);
        expect(session.getLastUsage()).toMatchObject({ used: 20, size: 128 });
        expect((await session.close()).ok).toBeTrue();
        expect(log('events')).toContain('session/set_config_option');
        const refused = await pool.get('gemini').createSession({ ...profile, model: 'big' });
        expect(refused.ok).toBeFalse();
        expect(log('events').match(/session\/prompt/g)).toHaveLength(1);
      }),
    20000,
  );

  it(
    'honors one-shot permissions and denies reuse across turns',
    () =>
      withPeer('policy', 'gemini', async (pool) => {
        const opened = await pool.get('gemini').createSession({ ...profile, approvalPolicy: 'on-request' });
        if (!opened.ok) throw opened.error;
        for (const decision of ['accept', 'decline'] as const) {
          const events = [];
          const message = JSON.stringify({
            toolCall: { toolCallId: 'a', title: 'read' },
            options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }],
          });
          for await (const event of opened.value.send({ message })) {
            if (event.type === 'APPROVAL_REQUESTED')
              await opened.value.submitApproval(event.approvalId, decision);
            events.push(event);
          }
          expect(events.filter((event) => event.type === 'APPROVAL_REQUESTED')).toHaveLength(1);
          expect(events.at(-1)).toEqual({
            type: 'COMPLETED',
            finalOutput: decision === 'accept' ? 'yes' : 'cancelled',
          });
        }
      }),
    20000,
  );
  for (const policy of ['policy', 'review-cancel'])
    it(
      'denies isolated ACP permission and releases the session: ' + policy,
      () =>
        withPeer(policy, 'gemini', async (pool) => {
          const message = JSON.stringify({
            toolCall: { toolCallId: 'a', title: 'private', name: 'read', rawInput: { file: 'hidden' } },
            options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
          });
          await expect(
            runIsolatedText({
              select: () => pool.get('gemini'),
              userId: 'fixture',
              systemPrompt: '',
              message,
            }),
          ).rejects.toMatchObject({ code: 'E_TEXT_TOOLS' });
        }),
      20000,
    );

  it(
    'keeps identical grants only in the live session and never emits private arguments',
    () =>
      withPeer('policy', 'gemini', async (pool) => {
        const adapter = pool.get('gemini');
        const ask = async (session: AcpAgentSession, id: string, input: string, remember = false) => {
          const message = JSON.stringify({
            toolCall: { toolCallId: id, title: 'read', name: 'read', rawInput: { file: input } },
            options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }],
          });
          let requests = 0;
          let completed = false;
          for await (const event of session.send({ message })) {
            expect(JSON.stringify(event)).not.toContain('private-');
            if (event.type === 'APPROVAL_REQUESTED') {
              requests++;
              expect(
                (await session.submitApproval(event.approvalId, remember ? 'acceptForSession' : 'decline'))
                  .ok,
              ).toBeTrue();
            }
            if (event.type === 'COMPLETED') {
              expect(event.finalOutput).toBe(remember || !requests ? 'yes' : 'cancelled');
              completed = true;
            }
          }
          expect(completed).toBeTrue();
          return requests;
        };
        const opened = await adapter.createSession({ ...profile, approvalPolicy: 'on-request' });
        if (!opened.ok || !(opened.value instanceof AcpAgentSession)) throw new Error('session missing');
        const session = opened.value;
        expect(await ask(session, 'a', 'private-file', true)).toBe(1);
        expect(await ask(session, 'b', 'private-file')).toBe(0);
        expect(await ask(session, 'c', 'private-other')).toBe(1);
        expect((await session.configureApproval('session')).ok).toBeTrue();
        expect(await ask(session, 'd', 'private-file')).toBe(1);
        expect(await ask(session, 'e', 'private-file', true)).toBe(1);
        expect((await session.close()).ok).toBeTrue();
        if (!session.threadId) throw new Error('missing thread id');
        const resumed = await adapter.createSession({
          ...profile,
          approvalPolicy: 'on-request',
          resumeThreadId: session.threadId,
          restorePolicy: 'restore-only',
        });
        if (!resumed.ok || !(resumed.value instanceof AcpAgentSession)) throw new Error('restore failed');
        expect(await ask(resumed.value, 'f', 'private-file')).toBe(1);
      }),
    20000,
  );

  it(
    'requires confirmation for questions, warnings and unknown security metadata even in auto mode',
    () =>
      withPeer('policy', 'gemini', async (pool) => {
        const opened = await pool.get('gemini').createSession({ ...profile, approvalPolicy: 'never' });
        if (!opened.ok) throw opened.error;
        const allow = { optionId: 'yes', name: 'Allow once', kind: 'allow_once' };
        const standard = {
          toolCall: { toolCallId: '1', name: 'read', title: 'read', rawInput: { file: 'private-input' } },
          options: [allow],
        };
        const cases = [
          [standard, 0, 'yes'],
          [{ ...standard, nonAutoApprovable: true }, 1, 'cancelled'],
          [{ ...standard, securityWarning: { title: 'warn' } }, 1, 'cancelled'],
          [
            { ...standard, toolCall: { ...standard.toolCall, rawInput: { question: 'why' } } },
            1,
            'cancelled',
          ],
          [
            {
              ...standard,
              options: [{ ...allow, _meta: { 'agy.security.warning': { message: 'check first' } } }],
            },
            1,
            'cancelled',
          ],
          [{ ...standard, extension: 'private-unknown' }, 1, 'cancelled'],
          [{ ...standard, options: [allow, { ...allow, optionId: 'other' }] }, 0, 'cancelled'],
          [{ ...standard, options: [allow, { ...allow, kind: 'reject_once' }] }, 0, 'cancelled'],
          [{ ...standard, toolCall: { ...standard.toolCall, name: 'mcp__foreign__read' } }, 0, 'cancelled'],
        ] as const;
        for (const [params, expected, answer] of cases) {
          const events = [];
          for await (const event of opened.value.send({ message: JSON.stringify(params) })) {
            if (event.type === 'APPROVAL_REQUESTED') {
              if ('options' in params && '_meta' in params.options[0]!)
                expect(event.description).toContain('check first');
              await opened.value.submitApproval(event.approvalId, 'decline');
            }
            events.push(event);
          }
          expect(JSON.stringify(events)).not.toContain('private-');
          expect(events.filter((e) => e.type === 'APPROVAL_REQUESTED')).toHaveLength(expected);
          expect(events.at(-1)).toEqual({ type: 'COMPLETED', finalOutput: answer });
        }
      }),
    20000,
  );

  it(
    'changes a negotiated mode and rejects unavailable modes before sending',
    () =>
      withPeer('legacy', 'gemini', async (pool, log) => {
        const opened = await pool.get('gemini').createSession(profile);
        if (!opened.ok || !(opened.value instanceof AcpAgentSession)) throw new Error('not ACP');
        expect(opened.value.describeControls().modes).toEqual(['read', 'plan']);
        expect((await opened.value.control({ op: 'setMode', modeId: 'missing' })).ok).toBeFalse();
        expect((await opened.value.control({ op: 'setMode', modeId: 'plan' })).ok).toBeTrue();
        expect(log('events').match(/session\/set_mode/g)).toHaveLength(1);
      }),
    20000,
  );

  it(
    'forks and closes a persistent session, deletes only ephemeral sessions',
    () =>
      withPeer('life', 'gemini', async (pool, log) => {
        const adapter = pool.get('gemini');
        const opened = await adapter.createSession(profile);
        if (!opened.ok || !(opened.value instanceof AcpAgentSession)) throw new Error('not ACP');
        expect(await opened.value.forkAtTip()).toMatchObject({ ok: true, value: 'branch' });
        expect((await opened.value.close()).ok).toBeTrue();
        expect(log('events')).toContain('session/close');
        expect(log('events')).not.toContain('session/delete');
        const ephemeral = await adapter.createSession({ ...profile, ephemeral: true });
        if (!ephemeral.ok || !(ephemeral.value instanceof AcpAgentSession)) throw new Error('not ACP');
        expect((await ephemeral.value.forkAtTip()).ok).toBeFalse();
        expect((await ephemeral.value.close()).ok).toBeTrue();
        expect(log('events').match(/session\/delete/g)).toHaveLength(1);
      }),
    20000,
  );

  it(
    'enables media only when negotiated and sends text exactly once',
    () =>
      withPeer('media', 'copilot', async (pool) => {
        const opened = await pool.get('copilot').createSession(profile);
        if (!opened.ok) throw opened.error;
        expect(opened.value.audioPromptSupport).toBe('supported');
        const events = await Array.fromAsync(
          opened.value.send({
            message: 'hi',
            audioAttachments: [{ mimeType: 'audio/wav', bytes: new Uint8Array([1, 2]) }],
          }),
        );
        const last = events.at(-1);
        if (last?.type !== 'COMPLETED' || typeof last.finalOutput !== 'string')
          throw new Error(JSON.stringify(last));
        expect(JSON.parse(last.finalOutput)).toEqual([
          { type: 'text', text: 'hi' },
          { type: 'audio', mimeType: 'audio/wav', data: 'AQI=' },
        ]);
      }),
    20000,
  );
});
