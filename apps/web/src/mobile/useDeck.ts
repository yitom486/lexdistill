import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { receipt, intervals, cardSchema, loadDeck, queueAt, starterCards, type Card, type Review, type ScheduledCard } from './deck.js';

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
    mutationFn: async (input: Write) => {
      if (input.kind === 'add') {
        const card = cardSchema.parse(input.card);
        return receipt(await invoke('add_card', { card }), card.id, 0);
      }
      const { review } = input;
      return receipt(await invoke('rate_card', { review }), review.cardId, review.revision);
    },
    retry: false,
    networkMode: 'always',
    onSuccess: saved => {
      client.setQueryData<ScheduledCard[]>(key, cards => {
        if (!cards) return undefined;
        if (!cards.some(card => card.id === saved.id)) return [...cards, saved];
        return cards.map(card => card.id === saved.id ? saved : card);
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

export function useIntervals(card: ScheduledCard, revealed: boolean) {
  return useQuery({
    queryKey: ['mobile', 'intervals', card.id, card.revision],
    queryFn: async () => intervals.parse(await invoke('preview_card', {
      cardId: card.id, revision: card.revision,
    })),
    enabled: revealed,
    retry: false,
    networkMode: 'always',
    gcTime: 0,
  });
}
