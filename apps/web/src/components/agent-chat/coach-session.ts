import { useLayoutEffect, useState, type SetStateAction } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createStore, useStore } from 'zustand';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import type { AgentTurnHealth, ChatMessage } from './chat-shared.js';

export interface CoachSessionState {
  messages: ChatMessage[];
  busy: boolean;
  health: AgentTurnHealth;
  usagePercent: number | null;
  restoreId: string;
}

// Only the active conversation per language is retained in memory. The ledger
// owns durable history. Never persist in-flight messages, approvals or audio.
const sessions = new WeakMap<QueryClient, Map<TrackLanguage, CoachSession>>();

function createSession(scope: string, threadId: string, messages: ChatMessage[]) {
  const store = createStore<CoachSessionState>(() => ({
    messages, busy: false, health: { state: 'idle' }, usagePercent: null, restoreId: threadId,
  }));
  return {
    scope, threadId, store,
    turnEpochRef: { current: 0 },
    runningRef: { current: false },
    queueDrainRef: { current: false },
    queueTimerRef: { current: null as ReturnType<typeof setTimeout> | null },
    lastCoachPromptRef: { current: null as string | null },
    setUsagePercent: (usagePercent: number | null) => store.setState({ usagePercent }),
    setBusy: (busy: boolean) => store.setState({ busy }),
    setAgentTurnHealth: (health: AgentTurnHealth) => store.setState({ health }),
    setMessages: (update: SetStateAction<ChatMessage[]>) =>
      store.setState(({ messages }) => ({ messages: typeof update === 'function' ? update(messages) : update })),
  };
}

export type CoachSession = ReturnType<typeof createSession>;

export function useCoachSession(track: TrackLanguage, threadId: string, scope: string, initial: ChatMessage[]) {
  const client = useQueryClient();
  // Explicit thread selection remounts the binding. Receiving the first thread
  // ID must leave the current stream intact.
  const [session] = useState(() => {
    const previous = sessions.get(client)?.get(track);
    return previous && previous.turnEpochRef.current > 0 && previous.scope === scope && previous.threadId === threadId
      ? previous : createSession(scope, threadId, initial);
  });
  useLayoutEffect(() => {
    let slots = sessions.get(client);
    if (!slots) sessions.set(client, slots = new Map());
    slots.set(track, session);
  }, [client, track, session]);
  const state = useStore(session.store);
  return { session, ...state, isSelected: () => sessions.get(client)?.get(track) === session };
}

export function forgetCoachSession(client: QueryClient, track: TrackLanguage) {
  sessions.get(client)?.delete(track);
}
