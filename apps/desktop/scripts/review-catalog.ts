// Build input for the desktop host. Never executed by the installed app.
import { writeFileSync } from 'node:fs';
import { BASELINE_SQL, LEDGER_SQL, SCHEMA_MIGRATIONS } from '../../../packages/storage-sqlite/src/ddl.ts';
import { INITIAL_CARD_SEEDS, INITIAL_EN_CARD_SEEDS } from '../../../packages/flashcards/src/starter-cards.ts';

const destination = process.argv[2];
if (!destination) throw new Error('Expected the build output path');
writeFileSync(destination, JSON.stringify({
  migrations: [
    { version: 1, name: 'v1-clean-baseline', statements: [BASELINE_SQL, LEDGER_SQL] },
    ...SCHEMA_MIGRATIONS.map(({ version, name, statements, sql }) => ({
      version, name, statements: statements?.length ? statements : [sql],
    })),
  ],
  starters: { ja: INITIAL_CARD_SEEDS, en: INITIAL_EN_CARD_SEEDS },
}));
