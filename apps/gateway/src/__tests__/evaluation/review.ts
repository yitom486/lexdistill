import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { evidenceHash } from '../../modules/learning-progress/persistence/evidence-hash.js';
import { choiceConflict } from '../../modules/learning-progress/assessment/choice-quality.js';
import { cases } from './questions.js';
import { pilot } from './pilot.js';

const languages = ['en', 'ja', 'ko'] as const;
const version = 'evaluation-v1';
type Verdict = typeof cases[number]['expected'];
const judgmentSchema = z.object({
  answer: z.enum(['A', 'B', 'C', 'D', 'ambiguous', 'unsupported', 'mismatch']),
  difficulty: z.enum(['easier', 'matched', 'harder', 'unsure']),
  guidanceFit: z.enum(['yes', 'no', 'unsure']).nullable(),
  note: z.string().max(500).optional(),
}).strict();
type Judgment = z.infer<typeof judgmentSchema>;

const panel = cases.map(({ id, language, content, coaching, expected }) => {
  if (content.type !== 'choice' || !content.passage || content.options.length > 4) throw new Error('题型不适用于评测');
  const { skillId, level, passage, prompt, options } = content;
  const task = { language, skillId, level, passage, prompt, options, coaching };
  const item = { id: evidenceHash(version, task), ...task };
  const native = pilot.find(row => row.id === id);
  if (native && (native.digest !== evidenceHash(version, language, content)
      || (native.answer !== null && (native.answer === content.answer) !== (native.verdict === 'agree')))) {
    throw new Error('盲答记录与当前题目不一致');
  }
  return { item, key: content.answer, expected, native, blocked: Boolean(choiceConflict(content)) };
});
if (panel.filter(row => row.native).length !== pilot.length || new Set(panel.map(r => r.item.id)).size !== panel.length) {
  throw new Error('评测题目或盲答记录不唯一');
}

export function reviewPacket() {
  return { version, items: panel.map(({ item }) => ({ ...structuredClone(item), judgment: null }))
    .sort((a, b) => a.id.localeCompare(b.id)) };
}

type Pair = { reference: Verdict; observed: Verdict };
function compare(pairs: Pair[]) {
  const exact = pairs.filter(row => row.reference === row.observed).length;
  const valid = pairs.filter(row => row.reference === 'agree').length;
  return { compared: pairs.length, exact, exactRate: pairs.length ? exact / pairs.length : null,
    valid, invalid: pairs.length - valid,
    falseBlocks: pairs.filter(row => row.reference === 'agree' && row.observed !== 'agree').length,
    missedBlocks: pairs.filter(row => row.reference !== 'agree' && row.observed === 'agree').length };
}

export function syntheticReport() {
  const perLanguage = languages.map(language => {
    const rows = panel.filter(row => row.item.language === language);
    const local = compare(rows.map(row => ({ reference: row.expected === 'mismatch' ? 'mismatch' : 'agree',
      observed: row.blocked ? 'mismatch' : 'agree' })));
    const native = compare(rows.flatMap(row => row.native
      ? [{ reference: row.expected, observed: row.native.verdict }] : []));
    return { language, localCategoryOnly: local, native };
  });
  return { model: pilot[0]!.modelId, source: 'synthetic', perLanguage };
}

type Marked = { row: typeof panel[number]; judgment: Judgment; verdict: Verdict };
function metrics(marked: Marked[], total: number) {
  const difficulty = { easier: 0, matched: 0, harder: 0, unsure: 0 };
  const guidanceFit = { yes: 0, no: 0, unsure: 0 };
  for (const { judgment } of marked) {
    difficulty[judgment.difficulty]++;
    if (judgment.guidanceFit) guidanceFit[judgment.guidanceFit]++;
  }
  return { reviewed: marked.length, pending: total - marked.length, difficulty, guidanceFit,
    reference: compare(marked.map(({ row, verdict }) => ({ reference: verdict, observed: row.expected }))),
    native: compare(marked.flatMap(({ row, verdict }) => row.native
      ? [{ reference: verdict, observed: row.native.verdict }] : [])) };
}

export function scorePacket(input: unknown) {
  const { items } = z.object({ version: z.literal(version),
    items: z.array(z.object({ id: z.string(), judgment: judgmentSchema.nullable() }).passthrough()).length(panel.length),
  }).strict().parse(input);
  const remaining = new Map(panel.map(row => [row.item.id, row]));
  const marked: Marked[] = [];
  for (const { judgment, ...task } of items) {
    const row = remaining.get(task.id);
    if (!row || !isDeepStrictEqual(task, row.item)) throw new Error('题目重复或已变更');
    remaining.delete(task.id);
    if (!judgment) continue;
    const { answer, guidanceFit } = judgment;
    if ((guidanceFit === null) !== (row.item.coaching === null)) throw new Error('建议标注不适用');
    const special = answer === 'ambiguous' || answer === 'unsupported' || answer === 'mismatch';
    if (!special && answer.charCodeAt(0) - 65 >= row.item.options.length) throw new Error('选项超出范围');
    marked.push({ row, judgment, verdict: special ? answer : answer === row.key ? 'agree' : 'disagree' });
  }
  return { source: 'external-unverified', ...metrics(marked, panel.length),
    languages: Object.fromEntries(languages.map(language => [language, metrics(
      marked.filter(m => m.row.item.language === language), panel.filter(r => r.item.language === language).length)])) };
}
