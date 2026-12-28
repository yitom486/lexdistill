import { z } from 'zod';
import { BusinessError, err, type Result } from '@lexdistill/shared';
import type { TargetLanguageCode } from '@lexdistill/protocol';
import type { AcpConversationLedger } from '../runtime/acp-history/acp-conversation-ledger.js';

type Binding = ReturnType<AcpConversationLedger['binding']>;
export interface LiveSession {
  threadId?: string | undefined;
  retired: boolean;
  matchingSelection: boolean;
  tools: string[];
}
export interface TurnSelection {
  language: TargetLanguageCode;
  lane: string;
  runtimeId: string;
  fresh: boolean;
  explicitTools: boolean;
  control: boolean;
  tools: string[];
}
export type TurnQuery = {
  action: 'turn';
  turn: TurnSelection & {
    requested: Binding;
    active?: (Omit<LiveSession, 'threadId'> & { binding: Binding }) | undefined;
  };
};
type Read = <T>(query: TurnQuery, parse: (raw: unknown) => T) => Promise<Result<T, BusinessError>>;

const stale = () =>
  new BusinessError('E_AGENT_STALE', '当前会话或学习档案已变化，请刷新后重试。', 'VALIDATION');

/** Take one metadata snapshot. No context text, titles, tool input or provider settings. */
export function createTurnPlanner(ledger: AcpConversationLedger, read: Read) {
  return async (selection: TurnSelection, threadId: string | undefined, live?: LiveSession) => {
    const binding = (id?: string) => (id ? ledger.binding(id) : undefined);
    const requested = binding(threadId);
    if (threadId && !requested) return err(stale());
    const active = live && {
      binding: binding(live.threadId),
      matchingSelection: live.matchingSelection,
      retired: live.retired,
      tools: live.tools,
    };
    return read({ action: 'turn', turn: { ...selection, requested, active } }, (raw) => {
      const result = z
        .object({
          language: z.literal(selection.language),
          lane: z.literal(selection.lane),
          runtimeId: z.literal(selection.runtimeId),
          decision: z.enum(['open', 'reuse', 'replace']),
          current: z.string().min(1).nullable(),
          requested: z.literal(threadId ?? null),
          resume: z.string().min(1).nullable(),
        })
        .strict()
        .parse(raw);
      const { decision, current, resume } = result;
      if (
        (decision === 'open') !== !live ||
        (current !== null && current !== live?.threadId) ||
        (decision === 'reuse' &&
          (!current || live?.retired || selection.fresh || (threadId && threadId !== current))) ||
        (selection.control && (decision !== 'reuse' || current !== threadId)) ||
        (resume !== null &&
          (resume !== threadId || selection.fresh || selection.explicitTools || decision === 'reuse')) ||
        JSON.stringify(requested) !== JSON.stringify(binding(threadId)) ||
        JSON.stringify(active?.binding) !== JSON.stringify(binding(live?.threadId))
      )
        throw stale();
      return { decision, resume: resume ?? undefined };
    });
  };
}
