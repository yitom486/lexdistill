import { useRef } from 'react';
import { generateId } from '@lexdistill/shared';

/** Keep one card ID while the same selection is retried after an uncertain write. */
export function useCardAttempt() {
  const pending = useRef<{ key: string; id: string } | null>(null);
  return (scope: string, text: string) => {
    const key = JSON.stringify([scope, text]);
    if (pending.current?.key !== key) pending.current = { key, id: generateId('card') };
    const { id } = pending.current;
    return {
      id,
      finish() {
        if (pending.current?.id === id) pending.current = null;
      },
    };
  };
}
