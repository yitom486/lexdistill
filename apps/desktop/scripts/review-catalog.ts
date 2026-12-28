// Build input for the desktop host. Never executed by the installed app.
import { evidence } from './evidence-catalog.ts';
import { KANA_SEEDS } from '../../../packages/storage-sqlite/src/seeds/kana-seed.ts';
import { HANGUL_SEEDS } from '../../../packages/storage-sqlite/src/seeds/hangul-seed.ts';
import { LESSON_SEEDS } from '../../../packages/storage-sqlite/src/seeds/lesson-seed.ts';
import { PITCH_LEXICON } from '../../../packages/storage-sqlite/src/seeds/pitch-seed.ts';
import { INITIAL_READING_SEEDS } from '../../../packages/storage-sqlite/src/seeds/reading-seed.ts';
import { LEARNING_CONTENT_TEMPLATE_SEEDS } from '../../../packages/storage-sqlite/src/seeds/content-template-seed.ts';
import { acceptedDbTypesForBlock } from '../../../packages/learning/src/practice/question-assembly.ts';
import { mapQuestionType } from '../../../packages/learning/src/practice/pool-mapping.ts';
import { PracticeBlockKindSchema } from '../../../packages/protocol/src/schemas/practice-plan.ts';
import { defaultQuizSkill } from '../../gateway/src/modules/learning-content/application/actions/shared.ts';
import { NOVICE_SAFE_SKILL, GATE_LEVEL_ORDER, isSkillAllowedForLevel, listKnownSkillIds, tierCapForLevel } from '../../../packages/learner-core/src/skill-gate.ts';
import { blueprintFor } from '../../../packages/learning/src/practice/assessment-blueprint.ts';
import { LEVEL_ORDER, LEVEL_THRESHOLDS, levelProgressHint } from '../../../packages/learner-core/src/level.ts';
import { warmupItems } from '../../gateway/src/modules/learning-progress/domain/warmup-items.ts';
import { StudyGoalSchema, isExamGoal } from '../../../packages/protocol/src/schemas/profile.ts';
import { unitsForTrack } from '../../../packages/learner-core/src/course-units.ts';
import { JLPT_ORDER, LEVEL_JLPT_CEILING, MASTERY_UNLOCK_RATIO, MASTERED_STABILITY_DAYS } from '../../../packages/learner-core/src/vocab-gate.ts';
import { WORDLIST_GROUPS, WORDLIST_SQL, bankJlptLevel } from '../../../packages/storage-sqlite/src/adapters/dictionary/wordlists.ts';
import { seedSourceSpecs } from '../../../packages/storage-sqlite/src/seeds/seed-sources.ts';
import { STARTER_WORD_SEEDS, STARTER_SOURCE_LABEL } from '../../../packages/storage-sqlite/src/seeds/starter-words-seed.ts';
import { N5_WORD_SEEDS, N5_SOURCE_LABEL } from '../../../packages/storage-sqlite/src/seeds/n5-words-seed.ts';
import { morphology } from './morphology-rules.ts';
import { YOMITAN_POS_LABELS } from '../../../packages/lexicon/src/sources/yomitan.ts';
import { DICTIONARY_PACKAGE_CATALOG, JMDICT_POS_LABELS } from '../../gateway/src/modules/dictionary/application/dictionary-packages.ts';
import { writeFileSync } from 'node:fs';
import { BASELINE_SQL, LEDGER_SQL, SCHEMA_MIGRATIONS } from '../../../packages/storage-sqlite/src/ddl.ts';
import { BUILTIN_CARD_FORMATS, FIELD_GUESS_TABLE } from '../../../packages/flashcards/src/render/card-templates.ts';
import { INITIAL_CARD_SEEDS, INITIAL_EN_CARD_SEEDS } from '../../../packages/flashcards/src/starter-cards.ts';

const destination = process.argv[2];
if (!destination) throw new Error('Expected the build output path');
writeFileSync(destination, JSON.stringify({
  evidence,
  migrations: [
    { version: 1, name: 'v1-clean-baseline', statements: [BASELINE_SQL, LEDGER_SQL] },
    ...SCHEMA_MIGRATIONS.map(({ version, name, statements, sql }) => ({
      version, name, statements: statements?.length ? statements : [sql],
    })),
  ],
  assembly: {
    placement: {
      ...LEVEL_THRESHOLDS, levels: LEVEL_ORDER,
      blueprints: Object.fromEntries((['ja', 'en', 'ko'] as const).map(track => [track,
        Object.fromEntries(LEVEL_ORDER.map(level => [level, blueprintFor(track, level)]))])),
    },
    readings: INITIAL_READING_SEEDS,
    templates: LEARNING_CONTENT_TEMPLATE_SEEDS.filter(t =>
      ['generate_quiz', 'generate_writing_prompt', 'dictation'].includes(t.action)).sort((a,b) => a.sortOrder - b.sortOrder),
    skills: Object.fromEntries((['en','ja','ko'] as const).map(lang =>
      [lang, [...new Set([defaultQuizSkill(lang), NOVICE_SAFE_SKILL[lang]])]])),
    formats: Object.fromEntries(PracticeBlockKindSchema.options.map(kind => [kind,
      acceptedDbTypesForBlock({kind, id:'catalog', count:1, gradingMode:'AUTO_IMMEDIATE'}).map(mapQuestionType)])),
  },
  gates: Object.fromEntries(GATE_LEVEL_ORDER.map(level => [level, {
    cap: tierCapForLevel(level),
    blocked: listKnownSkillIds().filter(id => !isSkillAllowedForLevel(id, level)),
  }])),
  planning: {
    units: (['en', 'ja', 'ko'] as const).flatMap(unitsForTrack),
    hints: Object.fromEntries(LEVEL_ORDER.map(currentLevel => [currentLevel, levelProgressHint({
      currentLevel, track: 'en', alphabet: null, collectedCount: 0, quizDays: [], examPassToday: false,
    })])),
    exams: Object.fromEntries(StudyGoalSchema.options.map(goal => [goal, isExamGoal(goal)])),
    bank: warmupItems,
  },
  cardFormats: BUILTIN_CARD_FORMATS,
  apkgMarkers: Object.fromEntries(FIELD_GUESS_TABLE.flatMap(({names, marker}) => names.map(name => [name, marker]))),
  pitch: PITCH_LEXICON,
  curriculum: { kana: KANA_SEEDS, hangul: HANGUL_SEEDS, lessons: LESSON_SEEDS },
  dictionaryLabels: { 'jmdict-xml': JMDICT_POS_LABELS, 'yomitan-zip': YOMITAN_POS_LABELS },
  dictionaries: DICTIONARY_PACKAGE_CATALOG,
  wordlists: {
    rules: {
      levels: JLPT_ORDER, ceilings: LEVEL_JLPT_CEILING,
      ratio: MASTERY_UNLOCK_RATIO, days: MASTERED_STABILITY_DAYS,
      units: (['en', 'ja', 'ko'] as const).flatMap(track => unitsForTrack(track)
        .flatMap(({ id, evidence }) => evidence.type === 'words-studied' ? [{ id, track, ...evidence }] : [])),
    },
    sql: WORDLIST_SQL,
    groups: WORDLIST_GROUPS.map(g => ({ ...g, jlpt: bankJlptLevel(g.id) })),
    sources: seedSourceSpecs().map(({ entryIds, ...source }) => {
      const starter = STARTER_WORD_SEEDS.filter(word => entryIds.has(word.id));
      const words = starter.length ? starter : N5_WORD_SEEDS.filter(word => entryIds.has(word.id));
      if (words.length !== entryIds.size) throw new Error('Incomplete wordlist source ' + source.rowId);
      return { ...source, words, label: starter.length ? STARTER_SOURCE_LABEL : N5_SOURCE_LABEL };
    }),
  },
  morphology,
  starters: { ja: INITIAL_CARD_SEEDS, en: INITIAL_EN_CARD_SEEDS },
}));
