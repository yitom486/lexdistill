import type { SetStateAction } from 'react';
import { createStore } from 'zustand';

// In-flight content belongs to the session and must never go to localStorage.
export function createTutorSession<Message, Approval = never>(key: string | undefined) {
  const store = createStore<{
    approvals: Approval[]; messages: Message[]; isTyping: boolean;
  }>(() => ({ approvals: [], messages: [], isTyping: false }));
  return {
    key, store,
    setIsTyping: (isTyping: boolean) => store.setState({ isTyping }),
    setApprovals: (next: SetStateAction<Approval[]>) =>
      store.setState(({ approvals }) => ({ approvals: typeof next === 'function' ? next(approvals) : next })),
    setMessages: (next: SetStateAction<Message[]>) =>
      store.setState(({ messages }) => ({ messages: typeof next === 'function' ? next(messages) : next })),
  };
}
