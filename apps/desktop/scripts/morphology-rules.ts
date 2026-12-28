// The desktop embeds the same ordered tables used by @lexdistill/lexicon.
// Only the build needs Bun. The installed host runs the analyzers in Rust.
import { JA_RULES } from '../../../packages/lexicon/src/morphology/deinflect.ts';
import { IRREGULARS } from '../../../packages/lexicon/src/morphology/en-stem.ts';
import { PREFIX_RULES, SUFFIX_RULES } from '../../../packages/lexicon/src/morphology/ko-deinflect.ts';

export const morphology = {
  english: IRREGULARS,
  japanese: JA_RULES.map(({ tag, ...rule }) => ({ ...rule, note: tag })),
  korean: SUFFIX_RULES.map(rule => ({ ...rule, pos: 'verb' })),
  prefixes: PREFIX_RULES,
};
