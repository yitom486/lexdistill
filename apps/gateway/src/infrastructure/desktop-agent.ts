import { z } from 'zod';
import { createTurnPlanner, type TurnQuery } from './desktop-agent-turn.js';
import { tutorTopic, type TargetLanguageCode, type TutorActivity } from '@lexdistill/protocol';
import { readDesktopState, type AnalysisRequest } from './desktop-analysis.js';
import { createDesktopRuntime, type RuntimeQuery } from './desktop-agent-runtime.js';
import { BusinessError, err, ok, type Result } from '@lexdistill/shared';
import type { AcpConversationLedger } from '../runtime/acp-history/acp-conversation-ledger.js';
import { desktopOwner as userId } from './desktop-owner.js';

type Scope = NonNullable<ReturnType<AcpConversationLedger['coachSnapshot']>>;
type Item = { id: string; message: string };
type Command =
  | { kind: 'items'; turns: Array<{ role: 'user' | 'assistant' }>; limit: number }
  | { kind: 'rename'; title: string }
  | { kind: 'archive' }
  | { kind: 'queue'; items: Item[]; limit: number }
  | { kind: 'enqueue'; size: number; message: string }
  | { kind: 'select' | 'remove'; items: Item[]; queuedId?: string | undefined };
type Query =
  | RuntimeQuery
  | TurnQuery
  | { action: 'status' }
  | { action: 'checkTrack'; language: TargetLanguageCode }
  | {
      action: 'activity';
      language: TargetLanguageCode;
      samples: ReturnType<AcpConversationLedger['tutorSamples']>;
    }
  | {
      action: 'sessions';
      entries: ReturnType<AcpConversationLedger['coachIndex']>;
      limit: number;
      search?: string | undefined;
      cursor?: string | undefined;
    }
  | { action: 'conversation'; scope: Scope; command: Command };
export type AgentRequest = { operation: 'studyAgent'; userId: string; query: Query };
const text = z.string().min(1);
const time = z.number().int().nonnegative().safe();
const queued = z.object({ id: text, text, clientUserMessageId: z.string() }).strict();
const header = z
  .object({
    id: text,
    name: z.string(),
    preview: z.string(),
    createdAt: time,
    updatedAt: time,
    ephemeral: z.literal(false),
  })
  .strict();
const missing = () => new BusinessError('E_SESSION_NOT_FOUND', '会话不存在或已归档。', 'VALIDATION');
const changed = () => new BusinessError('E_AGENT_STALE', '会话已变化，请刷新后重试。', 'VALIDATION');
const failure = () =>
  new BusinessError('E_AGENT_DESKTOP', '无法核对桌面会话，请刷新后重试。', 'AGENT_RUNTIME');
const size = (n: number, max: number) => Math.max(0, Math.min(max, Math.trunc(n)));

export function createDesktopAgent(
  ledger: AcpConversationLedger,
  send: (request: AgentRequest | AnalysisRequest) => Promise<unknown>,
) {
  async function request<T>(query: Query, parse: (raw: unknown) => T): Promise<Result<T, BusinessError>> {
    try {
      const raw = await send({ operation: 'studyAgent', userId, query });
      const fault = z
        .object({ error: z.enum(['missing', 'stale', 'invalid']) })
        .strict()
        .safeParse(raw);
      if (fault.success) {
        if (fault.data.error === 'missing') return err(missing());
        if (fault.data.error === 'invalid')
          return err(
            new BusinessError(
              'E_INVALID_INPUT',
              query.action === 'runtime'
                ? '运行时、额度或供应商信息不匹配，请核对参数。'
                : '会话请求参数不正确。',
              'VALIDATION',
            ),
          );
        if (query.action === 'conversation' && ['select', 'remove'].includes(query.command.kind))
          return err(
            new BusinessError(
              query.command.kind === 'select' ? 'E_QUEUE_EMPTY' : 'E_QUEUE_NOT_FOUND',
              '队列项已被消费或移除，请刷新。',
              'VALIDATION',
            ),
          );
        return err(changed());
      }
      const result = z
        .object({
          operation: z.literal('studyAgent'),
          userId: z.literal(userId),
          action: z.literal(query.action),
          data: z.unknown(),
        })
        .strict()
        .parse(raw);
      return ok(parse(result.data));
    } catch (cause) {
      return err(cause instanceof BusinessError ? cause : failure());
    }
  }
  const snapshot = (id: string) => ledger.coachSnapshot(id, userId);
  async function conversation<T>(
    id: string,
    command: Command,
    apply: (data: unknown) => T,
  ): Promise<Result<T, BusinessError>> {
    const scope = snapshot(id);
    if (!scope) return err(missing());
    return request({ action: 'conversation', scope, command }, (raw) => {
      const { result } = z
        .object({ sessionId: z.literal(id), updatedAt: z.literal(scope.updatedAt), result: z.unknown() })
        .strict()
        .parse(raw);
      const current = snapshot(id);
      if (!current) throw missing();
      if ((command.kind === 'rename' || command.kind === 'archive') && current.updatedAt !== scope.updatedAt)
        throw changed();
      return apply(result);
    });
  }
  const queue = (id: string) =>
    snapshot(id) ? ledger.queueList(id).map(({ id, message }) => ({ id, message })) : [];
  async function choose(id: string, kind: 'select' | 'remove', queuedId?: string) {
    const items = queue(id);
    return conversation(id, { kind, items, queuedId }, (raw) => {
      const item = z
        .object({ kind: z.literal(kind), id: text, text })
        .strict()
        .parse(raw);
      const expected = queuedId === undefined ? items[0] : items.find((row) => row.id === queuedId);
      if (!expected || item.id !== expected.id || item.text !== expected.message) throw changed();
      const selected = ledger.queuePeek(id, item.id);
      if (!selected || selected.message !== item.text)
        throw new BusinessError(
          kind === 'remove' ? 'E_QUEUE_NOT_FOUND' : 'E_QUEUE_EMPTY',
          '队列项已被移除。',
          'VALIDATION',
        );
      if (kind === 'remove' && !ledger.queueRemove(id, selected.id)) throw changed();
      return selected;
    });
  }
  return {
    runtime: createDesktopRuntime(request),
    plan: createTurnPlanner(ledger, request),
    async activity(language: TargetLanguageCode): Promise<TutorActivity[]> {
      const samples = ledger.tutorSamples(userId, language);
      const result = await request({ action: 'activity', language, samples }, (raw) => {
        const { activity } = z
          .object({
            language: z.literal(language),
            activity: z
              .array(
                z
                  .object({
                    topic: text,
                    followUps: z.number().int().positive(),
                    lastTutoredAt: z.string().datetime(),
                  })
                  .strict(),
              )
              .max(11),
          })
          .strict()
          .parse(raw);
        const seen = new Set<string>();
        return activity.map((row) => {
          const topic = tutorTopic(row.topic);
          if (!topic || topic !== row.topic || seen.has(topic)) throw changed();
          seen.add(topic);
          const held = samples.filter((sample) => sample.topic === topic);
          if (
            row.followUps > held.length ||
            !held.some((sample) => sample.at === Date.parse(row.lastTutoredAt))
          )
            throw changed();
          return { ...row, topic };
        });
      });
      if (!result.ok) throw result.error;
      return result.value;
    },
    checkTrack(language: TargetLanguageCode) {
      return request({ action: 'checkTrack', language }, (raw) => {
        z.object({ language: z.literal(language) })
          .strict()
          .parse(raw);
      });
    },
    async profile() {
      const state = await readDesktopState(send, userId);
      return state.ok ? ok(state.value.snapshot) : state;
    },
    async status() {
      const status = await request({ action: 'status' }, (raw) =>
        z
          .object({ available: z.literal(true), message: text })
          .strict()
          .parse(raw),
      );
      return status.ok ? status : ok({ available: false, message: status.error.message });
    },
    list(params?: { limit?: number; searchTerm?: string; cursor?: string }) {
      const entries = ledger.coachIndex(userId);
      const limit = size(params?.limit ?? 50, 100);
      return request(
        { action: 'sessions', entries, limit, search: params?.searchTerm, cursor: params?.cursor },
        (raw) => {
          const data = z
            .object({ sessions: header.array().max(limit), nextCursor: text.nullable() })
            .strict()
            .parse(raw);
          if (
            new Set(data.sessions.map((row) => row.id)).size !== data.sessions.length ||
            data.sessions.some(
              (row) =>
                !snapshot(row.id) ||
                !entries.some((entry) => entry.id === row.id && entry.updatedAt === row.updatedAt),
            ) ||
            (data.nextCursor && data.sessions.at(-1)?.id !== data.nextCursor)
          )
            throw changed();
          return data;
        },
      );
    },
    items(id: string, count = 100) {
      const limit = size(count, 100);
      const turns = ledger.coachTurns(id, userId);
      // Keep transcript bodies in the ledger snapshot, out of the bounded control channel.
      const roles = turns.map(({ role }) => ({ role }));
      return conversation(id, { kind: 'items', turns: roles, limit }, (raw) => {
        const expected = Math.min(turns.length, limit);
        const data = z
          .object({
            kind: z.literal('items'),
            items: z
              .object({ turnId: text, type: z.enum(['user_message', 'assistant_message']) })
              .strict()
              .array()
              .length(expected),
            nextCursor: z.null(),
          })
          .strict()
          .parse(raw);
        const items = data.items.map((row, i) => {
          const turn = turns[turns.length - expected + i];
          if (!turn || row.turnId !== id + ':t' + i || row.type !== turn.role + '_message') throw changed();
          const { role: _role, ...entry } = turn;
          return { ...row, ...entry };
        });
        return { items, nextCursor: data.nextCursor };
      });
    },
    rename(id: string, title: string) {
      return conversation(id, { kind: 'rename', title }, (raw) => {
        const { name } = z
          .object({ kind: z.literal('rename'), name: text.max(513) })
          .strict()
          .parse(raw);
        if (!ledger.rename(id, name)) throw missing();
        return name;
      });
    },
    archive(id: string) {
      return conversation(id, { kind: 'archive' }, (raw) => {
        z.object({ kind: z.literal('archive') })
          .strict()
          .parse(raw);
        if (!ledger.archive(id)) throw missing();
      });
    },
    queue(id: string, count = 20) {
      const limit = size(count, 20),
        items = queue(id);
      return conversation(id, { kind: 'queue', items, limit }, (raw) => {
        const data = z
          .object({ kind: z.literal('queue'), items: queued.array().length(Math.min(limit, items.length)) })
          .strict()
          .parse(raw);
        if (data.items.some((item, i) => item.id !== items[i]?.id || item.text !== items[i]?.message))
          throw changed();
        return { items: data.items };
      });
    },
    add(id: string, message: string, clientUserMessageId = '') {
      return conversation(id, { kind: 'enqueue', size: ledger.queueCount(id), message }, (raw) => {
        if (
          z
            .object({ kind: z.literal('enqueue'), full: z.literal(true) })
            .strict()
            .safeParse(raw).success
        )
          throw new BusinessError('E_QUEUE_FULL', '队列已满（20），请先消费再追加。', 'VALIDATION');
        const entry = z
          .object({ kind: z.literal('enqueue'), text: text.max(4001) })
          .strict()
          .parse(raw);
        const saved = ledger.queueAdd(id, entry.text);
        return { id: saved.id, text: saved.message, clientUserMessageId };
      });
    },
    async remove(id: string, queuedId: string) {
      const result = await choose(id, 'remove', queuedId);
      return result.ok ? ok(undefined) : result;
    },
    select: (id: string, queuedId?: string) => choose(id, 'select', queuedId),
    owns: (id: string, who: string) => who === userId && !!snapshot(id),
  };
}
export type DesktopAgent = ReturnType<typeof createDesktopAgent>;
