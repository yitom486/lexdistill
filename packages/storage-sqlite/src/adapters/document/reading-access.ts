import { and, eq, inArray, or } from 'drizzle-orm';
import { documents } from '../../schema.js';
import { INITIAL_READING_SEEDS } from '../../seeds/reading-seed.js';

const sharedIds = INITIAL_READING_SEEDS.map(set => set.id);

/** Only the bundled examples from the historical default account are public. */
export function readablePassages(userId: string) {
  return and(
    inArray(documents.sourceKind, ['ai_generated', 'news', 'user_import']),
    or(
      eq(documents.userId, userId),
      eq(documents.userId, 'system'),
      and(eq(documents.userId, 'default_user'), inArray(documents.id, sharedIds)),
    ),
  );
}
