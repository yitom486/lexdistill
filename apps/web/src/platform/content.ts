import { hashKey, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { desktopContentRequest, parseDesktopContent, type DesktopContentRequest } from '@lexdistill/protocol';
import { DEFAULT_USER_ID, QUERY_KEYS } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

export function useLocalContent() {
  const client = useQueryClient();
  // A lost receipt can mean the transaction already committed. Only a confirmed
  // save or a different set of inputs starts another collection.
  const pending = useRef<{ key: string; request: DesktopContentRequest } | null>(null);
  return async (input: Omit<DesktopContentRequest, 'requestId'>) => {
    const key = hashKey([input]);
    const request = pending.current?.key === key ? pending.current.request : desktopContentRequest(input);
    if (request.collect) pending.current = { key, request };
    try {
      const raw = await invokeLocal('local_generate_content', { request });
      const saved = parseDesktopContent(raw, DEFAULT_USER_ID, request);
      if (pending.current?.request === request) pending.current = null;
      return saved;
    } finally {
      if (request.collect) {
        const scope = [DEFAULT_USER_ID, request.language];
        void client.invalidateQueries({ queryKey: [...QUERY_KEYS.PRACTICE_COLLECTIONS, ...scope, true] });
        void client.invalidateQueries({ queryKey: [...QUERY_KEYS.QUESTIONS, ...scope] });
      }
    }
  };
}
