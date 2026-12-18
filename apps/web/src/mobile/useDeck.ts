import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { applyReview, cardSchema, loadDeck, queueAt, starterCards, type Card, type Review, type ScheduledCard } from './deck.js';

const key = ['mobile', 'deck'];
type Write = { kind: 'add'; card: Card } | { kind: 'rate'; review: Review };

export function useDeck() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: key,
    queryFn: async () => loadDeck(await invoke<unknown>('open_deck', { starters: starterCards })),
    retry: false,
    networkMode: 'always',
    staleTime: Infinity,
  });
  const save = useMutation({
    mutationFn: (input: Write) => input.kind === 'add'
      ? invoke<void>('add_card', { card: cardSchema.parse(input.card) })
      : invoke<void>('rate_card', { review: input.review }),
    retry: false,
    networkMode: 'always',
    onSuccess: (_, input) => {
      // Only patch the confirmed card. The full event log is read on startup or recovery.
      client.setQueryData<ScheduledCard[]>(key, cards => {
        if (!cards) return undefined;
        if (input.kind === 'add') {
          return [...cards, { ...input.card, revision: 0, state: null }];
        }
        const { review } = input;
        return cards.map(card => card.id === review.cardId ? applyReview(card, review) : card);
      });
    },
  });

  const [clock, tick] = useState(0);
  const queue = queueAt(query.data ?? [], Date.now());
  useEffect(() => {
    const refresh = () => tick(value => value + 1);
    document.addEventListener('visibilitychange', refresh);
    const timer = queue.next === null ? undefined :
      window.setTimeout(refresh, Math.min(Math.max(queue.next - Date.now(), 0), 2_147_483_647));
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.clearTimeout(timer);
    };
  }, [queue.next, clock]);

  return { query, queue, save };
}
