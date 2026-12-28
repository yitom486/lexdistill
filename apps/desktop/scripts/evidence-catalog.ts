import {
  DesktopPracticeProposalSchema, PracticePlanRunSchema, PracticePlanTemplateSchema, PracticePlanScheduleSchema,
  PracticeRunHeaderSchema, StoredPracticeAttemptSchema, PracticeRunItemSchema,
} from '../../../packages/protocol/src/schemas/practice-plan.ts';
import { readingTemplate } from '../../gateway/src/modules/curriculum/application/reading-template.ts';
import { practiceProposalRules } from '../../../packages/learning/src/practice-proposal.ts';
import { practiceRuleFeedback } from '../../gateway/src/modules/practice/tools/practice-rule-feedback.ts';
import { MODEL_REQUEST_LIMIT_MS } from '../../gateway/src/infrastructure/acp/text-limits.ts';
import { priority } from '../../gateway/src/modules/learning-progress/application/practice-reason.ts';
import { ReadingCheckSkill, ReadingProfileSchema } from '../../../packages/protocol/src/schemas/reading-evidence.ts';
import { checkProvenance, readingChecks } from '../../gateway/src/modules/learning-progress/assessment/reading-checks.ts';
import { evidenceHash } from '../../gateway/src/modules/learning-progress/persistence/evidence-hash.ts';
import { keyLabel, markedOption } from '../../../packages/learning/src/practice/draft-quality.ts';
import { categories, normalizedAssessmentText } from '../../../packages/learning/src/practice/choice-quality.ts';
import { AssessmentLibrarySchema, ArchiveMaterialSchema, ArchivedHeadingSchema, ImportReceiptSchema, ArchivedCatalogSchema, ArchivedMaterialSchema, MaxQuestionFileBytes, MaxQuestionRows, QuestionFileSchema, QuestionPreviewSchema } from '../../../packages/protocol/src/schemas/assessment-import.ts';
import { EvidenceChangeSchema, ReviewQuestionSchema, QuestionDecisionSchema, AssessmentModelStatusSchema, BlindReceiptSchema, ReadingMaterialSchema, MaterialPreviewSchema, MaxExcerptCharacters } from '../../../packages/protocol/src/schemas/assessment-model.ts';
import { TextbookExerciseAttemptSchema, ExerciseSnapshotSchema, ExerciseAnswerSchema, SubmitTextbookExerciseSchema } from '../../../packages/protocol/src/schemas/textbook-practice.ts';
import { BankSubjectiveAnswerResultSchema, GenerationConfigSchema, GenerationRunLimitsSchema } from '../../../packages/protocol/src/schemas/question-generation.ts';
import {
  BankPaperSnapshotSchema, BankSubmissionListSchema, GenerationTaskSnapshotSchema, GenerationTaskListSchema,
} from '../../../packages/protocol/src/schemas/generation-read.ts';
import {
  DesktopPresetAdjustmentSchema, DesktopPresetResolutionSchema, GenerationPresetBudgetSchema,
  GenerationPresetPolicy, GenerationSuggestionSchema, ResolvedGenerationPresetSchema,
} from '../../../packages/protocol/src/schemas/generation-presets.ts';
import { TextbookInspectionResultSchema } from '../../../packages/protocol/src/schemas/textbook-inspection.ts';
import { TextbookWriteSchemas, SaveTextbookOutlineResultSchema, ImportEventSchema, PendingChapterSchema, ChapterManifestSchema, PrintedKeySchema, TextbookASTSchema } from '../../../packages/document-model/src/index.ts';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { INITIAL_READING_SEEDS } from '../../../packages/storage-sqlite/src/seeds/reading-seed.ts';
import { examQuestions } from '../../gateway/src/modules/learning-progress/domain/exam-practice.ts';
import { ExamCommandSchema, ExamReceiptSchema } from '../../../packages/protocol/src/schemas/exam-practice.ts';
import { readingTransfer } from '../../gateway/src/modules/learning-progress/domain/reading-review.ts';
import { listPresets } from '../../gateway/src/modules/question-generation/presets.ts';
import { listNewsTopics } from '../../../packages/protocol/src/schemas/news.ts';
import { ReadingPassageSetSchema, SubmitReadingPracticeSchema, SubmitReadingReviewSchema, ReadingReceiptSchema, ReadingReviewSchema } from '../../../packages/protocol/src/schemas/reading.ts';
import { GeneratedQuestionSchema, QuizGradingResultSchema } from '../../../packages/protocol/src/schemas/quiz.ts';
import {
  AssessmentSkillSchema, AnswerAssessmentSchema, GradedAssessmentSchema, AssessmentProvenanceSchema, AssessmentContentSchema,
  AssessmentSyllabusSchema, SyllabusCoverageSchema, AssessmentPaperSchema, AssessmentListItemSchema, OpenAssessmentSchema, PracticeSetSize, NextPracticeSchema, TodayPracticeSchema,
} from '../../../packages/protocol/src/schemas/assessment.ts';

import {
  OBJECTIVE_KINDS, SUBJECTIVE_KINDS, VOCAB_KINDS, SUBJECTIVE_BATCH_MAX_COUNT,
} from '../../../packages/learning/src/practice/practice-plan.ts';

// Apply the learning package's block categories to writes only. Existing plans stay readable.
const templateRules = {
  properties: {
    schedule: { properties: { weekdays: { uniqueItems: true } } },
    blocks: { items: { allOf: [
      { if: { properties: { kind: { enum: [...OBJECTIVE_KINDS] } } },
        then: { properties: { gradingMode: { const: 'AUTO_IMMEDIATE' } } } },
      { if: { properties: { kind: { enum: [...SUBJECTIVE_KINDS] } } },
        then: { properties: { gradingMode: { not: { const: 'AUTO_IMMEDIATE' } } },
          if: { properties: { gradingMode: { const: 'AI_BATCH' } } },
          then: { properties: { count: { maximum: SUBJECTIVE_BATCH_MAX_COUNT } } } } },
      { if: { required: ['vocabularySource'] }, then: { properties: { kind: { enum: [...VOCAB_KINDS] } } } },
      { if: { required: ['translationDirection'] }, then: { properties: { kind: { const: 'TRANSLATION' } } } },
    ] } },
  },
};

// Only public prompts enter the board. The host verifies cross-field invariants separately.
const schemas = {
  ...TextbookWriteSchemas,
  savedOutline: SaveTextbookOutlineResultSchema,
  legacyTextbook: TextbookASTSchema, printedKey: PrintedKeySchema, textbookInspection: TextbookInspectionResultSchema,
  importEvent: ImportEventSchema, pendingChapter: PendingChapterSchema, chapterManifest: ChapterManifestSchema,
  presetAdjustment: DesktopPresetAdjustmentSchema, presetResolution: DesktopPresetResolutionSchema,
  presetBudget: GenerationPresetBudgetSchema, resolvedPreset: ResolvedGenerationPresetSchema,
  presetSuggestion: GenerationSuggestionSchema,
  generationConfig: GenerationConfigSchema, generationTasks: GenerationTaskListSchema,
  generationTask: GenerationTaskSnapshotSchema, bankItem: BankPaperSnapshotSchema, bankSubmissions: BankSubmissionListSchema,
  bankSubjectiveResult: BankSubjectiveAnswerResultSchema,
  textbookAttempt: TextbookExerciseAttemptSchema,
  textbookSnapshot: ExerciseSnapshotSchema, textbookAnswer: ExerciseAnswerSchema,
  practiceProposal: DesktopPracticeProposalSchema,
  template: PracticePlanTemplateSchema, schedule: PracticePlanScheduleSchema, run: PracticePlanRunSchema,
  runHeader: PracticeRunHeaderSchema, attempt: StoredPracticeAttemptSchema, runItem: PracticeRunItemSchema,
  examCommand: ExamCommandSchema, exam: ExamReceiptSchema, reading: ReadingReceiptSchema, review: ReadingReviewSchema,
  passage: ReadingPassageSetSchema, readAnswers: SubmitReadingPracticeSchema, readReview: SubmitReadingReviewSchema,
  questionFile: QuestionFileSchema, questionPreview: QuestionPreviewSchema, assessmentSkill: AssessmentSkillSchema,
  coachQuestion: GeneratedQuestionSchema, grade: QuizGradingResultSchema, content: AssessmentContentSchema, provenance: AssessmentProvenanceSchema,
  header: AssessmentListItemSchema, request: OpenAssessmentSchema, draft: AnswerAssessmentSchema,
  syllabus: AssessmentSyllabusSchema, coverage: SyllabusCoverageSchema,
  archiveMaterial: ArchiveMaterialSchema, archiveHeading: ArchivedHeadingSchema, importReceipt: ImportReceiptSchema,
  archiveCatalog: ArchivedCatalogSchema, archiveDetail: ArchivedMaterialSchema,
  readingMaterial: ReadingMaterialSchema, materialPreview: MaterialPreviewSchema,
  profile: ReadingProfileSchema, next: NextPracticeSchema, today: TodayPracticeSchema,
  paper: AssessmentPaperSchema, library: AssessmentLibrarySchema,
  evidenceChange: EvidenceChangeSchema, reviewQuestion: ReviewQuestionSchema, decision: QuestionDecisionSchema,
  modelStatus: AssessmentModelStatusSchema, blind: BlindReceiptSchema,
  submission: GradedAssessmentSchema,
};
export const evidence = {
  reading_templates: Object.fromEntries((['EN', 'JA', 'KO'] as const).map(language => [
    language.toLowerCase(),
    Array.from({ length: 5 }, (_, i) =>
      readingTemplate({ language, difficulty: i + 1, topic: '{{topic}}', newSetId: '{{id}}' })),
  ])),
  proposal_rules: Object.fromEntries((['en', 'ja', 'ko'] as const).map(language =>
    [language, practiceProposalRules(language)])),
  practice_rule_feedback: practiceRuleFeedback,
  generation_defaults: GenerationRunLimitsSchema.parse({}),
  questions: examQuestions,
  transfer: readingTransfer,
  topics: listNewsTopics(),
  presets: listPresets(),
  preset_policy: GenerationPresetPolicy,
  shared: INITIAL_READING_SEEDS.map(p => p.id),
  reading_skill: ReadingCheckSkill, priority,
  minimum: PracticeSetSize,
  max_archive_bytes: MaxQuestionFileBytes,
  max_question_rows: MaxQuestionRows,
  max_excerpt_chars: MaxExcerptCharacters,
  checks: Object.fromEntries(readingChecks.map(row => [
    evidenceHash('en', normalizedAssessmentText(row.content.passage ?? row.content.prompt)), row,
  ])),
  draft_rules: {
    key: '(?i)' + keyLabel.source, marked: '(?i)' + markedOption.source,
    ...Object.fromEntries(Object.entries(categories).map(([lang, rules]) => [lang,
      Object.fromEntries(Object.entries(rules).map(([name, pattern]) => [
        name, pattern.source.replaceAll('\\d', '[0-9]').replaceAll('\\b', '(?-u:\\b)'),
      ])),
    ])),
  },
  check_provenance: AssessmentProvenanceSchema.parse(checkProvenance),
  modelRequestLimitMs: MODEL_REQUEST_LIMIT_MS,
  schemas: {
    templateRules,
    // UUID is a format assertion only from JSON Schema 2019-09 onward.
    textbookRequestId: { ...zodToJsonSchema(SubmitTextbookExerciseSchema.shape.requestId),
      $schema: 'https://json-schema.org/draft/2020-12/schema' },
    ...Object.fromEntries(Object.entries(schemas).map(([name, schema]) =>
      [name, zodToJsonSchema(schema, { $refStrategy: 'none' })])),
  },
};
