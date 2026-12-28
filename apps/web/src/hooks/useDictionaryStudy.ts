import type { TrackLanguage } from '../learning/learning-shell.js';
import { useMarkCardStudiedMutation } from '../queries/cards-mistakes-questions.js';
import { useCollectDictionaryEntryMutation } from '../queries/dictionary-queries.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';

export function useDictionaryStudy(language: TrackLanguage, userIdOverride?: string) {
  const profileUserId = useUserProfileStore(state => state.profile.userId);
  const userId = userIdOverride || profileUserId || DEFAULT_USER_ID;
  const collect = useCollectDictionaryEntryMutation(language, userId);
  const markStudied = useMarkCardStudiedMutation(language, userId);

  // The collection already counted an encounter. Retrying the second step only needs its card.
  const collectedCardId = (entryId: string) => {
    const card = collect.data?.card;
    return collect.variables === entryId && card?.userId === userId && card.language === language
      ? card.id : undefined;
  };
  return { collect, markStudied, collectedCardId };
}
