import { z } from 'zod';
import {
  DesktopPracticeProposalSchema, PracticeBlockSpecSchema, type PracticeBlockSpec, type PracticeItemAttempt,
  PracticePlanTemplateSchema, PracticePlanRunSchema, PracticeRunHeaderSchema, PracticeRunItemSchema,
  StoredPracticeAttemptSchema, TargetLanguageSchema, type TargetLanguageCode, type PracticePlanTemplate,
} from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

export async function localPracticeProposal(language: TargetLanguageCode) {
  const value = await invokeLocal('local_practice_proposal', { language });
  const parsed = DesktopPracticeProposalSchema.safeParse(value);
  if (!parsed.success || parsed.data.userId !== DEFAULT_USER_ID || parsed.data.language !== language)
    throw new Error('无法核对练习建议的档案、语种或内容，请刷新后重试。');
  const {suggestedName, blocks} = parsed.data;
  return {suggestedName, blocks};
}

const owner = z.literal(DEFAULT_USER_ID);
const count = z.number().int().nonnegative();
const summary = z.object({
  runId: z.string().min(1), userId: owner, language: TargetLanguageSchema, source: z.literal('local'),
  summary: z.string().min(1), totalItems: count, submittedCount: count, gradedCount: count, correctCount: count,
  averageScore: z.number().min(0).max(100), commonIssues: z.array(z.string()).max(3),
  nextPlanSuggestions: z.array(z.string()), generatedAt: z.string().datetime(),
}).refine(s => s.correctCount <= s.gradedCount && s.gradedCount <= s.submittedCount);

async function read<T>(command: string, label: string, language: TargetLanguageCode,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>, runId?: string) {
  const raw = await invokeLocal(command, runId === undefined ? { language } : { language, runId });
  const result = z.object({ userId: owner, language: z.literal(language), data: schema }).safeParse(raw);
  if (!result.success || result.data.data === undefined) throw new Error(`练习${label}回执与当前档案或练习不符，请重试。`);
  return result.data.data;
}

function uniqueIds(rows: { id: string }[]) {
  return new Set(rows.map(r => r.id)).size === rows.length;
}

export function localPracticeTemplates(language: TargetLanguageCode) {
  return read('local_practice_templates', '模板', language,
    z.array(PracticePlanTemplateSchema).refine(rows =>
      uniqueIds(rows) && rows.every(row => row.userId === DEFAULT_USER_ID && row.language === language)));
}

export function practiceRunsKey(userId: string, language: TargetLanguageCode) {
  return ['desktop', 'practice-runs', userId, language] as const;
}

export type StartRun = { id: string } & (
  | { template: PracticePlanTemplate; blocks?: never }
  | { blocks: PracticeBlockSpec[]; template?: never }
);

export async function localStartPracticeRun(language: TargetLanguageCode, request: StartRun) {
  const { template } = request;
  if (template) checkTemplateScope(language, template);
  const raw = await invokeLocal('local_start_practice_run', { language, request });
  const result = z.object({
    userId: owner, language: z.literal(language), data: PracticePlanRunSchema,
  }).safeParse(raw);
  const run = result.data?.data;
  const blocks = template?.blocks ?? request.blocks;
  if (!run || run.id !== request.id || run.language !== language || run.userId !== DEFAULT_USER_ID ||
    run.status !== 'IN_PROGRESS' || run.completedAt !== undefined || !run.startedAt || run.createdAt !== run.startedAt ||
    run.templateId !== template?.id || run.templateRevision !== template?.revision ||
    JSON.stringify(run.blocks) !== JSON.stringify(z.array(PracticeBlockSpecSchema).parse(blocks))) {
    throw new Error('开练回执与本次练习不符，请重试。');
  }
  return run;
}

export interface SaveDraft {
  runId: string;
  itemId: string;
  previous: PracticeItemAttempt | null;
  userAnswer: string;
}

export async function localSavePracticeDraft(language: TargetLanguageCode, request: SaveDraft) {
  const raw = await invokeLocal('local_save_practice_draft', { language, request });
  const result = z.object({
    userId: owner, language: z.literal(language), data: StoredPracticeAttemptSchema,
  }).safeParse(raw);
  const saved = result.data?.data;
  if (!saved || saved.status !== 'DRAFT' || saved.runId !== request.runId || saved.itemId !== request.itemId ||
    saved.userAnswer !== request.userAnswer || (request.previous && saved.id !== request.previous.id) ||
    saved.submittedAt !== undefined || saved.gradingResult !== undefined || saved.gradedAt !== undefined) {
    throw new Error('草稿回执与本题不符，请重试。');
  }
  return saved;
}

const automaticGrade = z.object({
  isCorrect: z.boolean(), score: z.union([z.literal(0), z.literal(1)]),
  testedSkillId: z.string().min(1), correctAnswer: z.string().min(1), explanation: z.string(),
  gradedBy: z.enum(['rust', 'gateway']), source: z.literal('AUTO_IMMEDIATE'),
}).refine(g => g.score === Number(g.isCorrect));

export interface ObjectiveSubmission {
  runId: string;
  item: z.infer<typeof PracticeRunItemSchema>;
  userAnswer: string;
}

export async function localSubmitObjective(language: TargetLanguageCode, input: ObjectiveSubmission, placement = false) {
  const {runId, item, userAnswer} = input;
  const raw = await invokeLocal(placement ? 'local_submit_placement_answer' : 'local_submit_practice_objective', {
    language, request: {runId, itemId: item.itemId, userAnswer},
  });
  const result = z.object({
    userId: owner, language: z.literal(language),
    data: StoredPracticeAttemptSchema.extend({
      runId: z.literal(runId), itemId: z.literal(item.itemId), userAnswer: z.literal(userAnswer),
      status: z.literal('GRADED'), gradingResult: automaticGrade,
      submittedAt: z.string().datetime(), gradedAt: z.string().datetime(),
    }),
  }).safeParse(raw);
  const saved = result.data?.data;
  if (!saved || (saved.blockId !== item.blockId && !(saved.blockId === '' && saved.gradingResult.gradedBy === 'gateway')) ||
    saved.gradingResult.testedSkillId !== item.question.testedSkillId ||
    saved.gradingResult.correctAnswer !== item.question.correctAnswer ||
    saved.gradingResult.explanation !== item.question.explanation) {
    throw new Error('判分回执与本题不符，请重试。');
  }
  return saved;
}

export interface SubjectiveSubmission {
  runId: string;
  batch: boolean;
  items: Array<{
    item: z.infer<typeof PracticeRunItemSchema>;
    userAnswer: string;
    previous: PracticeItemAttempt | undefined;
  }>;
}

const ruleGrade = z.object({
  source: z.literal('rule'), score: z.number().int().min(0).max(100),
  accuracyRate: z.number(), isCorrect: z.boolean(), mistakeDetected: z.boolean(),
  grammarFeedback: z.string().min(1), nativeNuanceAdvice: z.string().min(1),
  negativeTransferTag: z.string().min(1).optional(), refinementSuggestion: z.string().min(1),
}).refine(g => g.accuracyRate === g.score / 100 && g.isCorrect === (g.score >= 80) && g.mistakeDetected !== g.isCorrect);

const ruleAttempt = StoredPracticeAttemptSchema.extend({
  status: z.literal('GRADED'), gradingResult: ruleGrade, userAnswer: z.string().min(1),
  submittedAt: z.string().datetime(), gradedAt: z.string().datetime(),
});

export async function localSubmitSubjective(language: TargetLanguageCode, { runId, items }: SubjectiveSubmission) {
  const request = {
    runId,
    items: items.map(({ item, userAnswer, previous }) => ({
      itemId: item.itemId, userAnswer,
      ...(previous && { previous: { id: previous.id, userAnswer: previous.userAnswer } }),
    })),
  };
  const raw = await invokeLocal('local_submit_practice_subjective', { language, request });
  const result = z.object({
    userId: owner, language: z.literal(language), data: z.array(ruleAttempt).min(1).refine(uniqueIds),
  }).safeParse(raw);
  const rows = result.data?.data;
  if (!rows || rows.length !== items.length || new Set(rows.map(a => a.itemId)).size !== rows.length ||
      rows.some((row, index) => {
        const { item, userAnswer, previous } = items[index]!;
        return row.runId !== runId || row.itemId !== item.itemId || row.userAnswer !== userAnswer ||
          (row.blockId !== item.blockId && row.blockId !== '') ||
          row.gradingResult.refinementSuggestion !== item.question.correctAnswer.trim() ||
          (previous && (row.id !== previous.id || (previous.submittedAt && row.submittedAt !== previous.submittedAt)));
      })) throw new Error('主观题批改回执与本次作答不符，请重试。');
  return rows;
}

export function localFinalizePracticeRun(language: TargetLanguageCode, runId: string) {
  return read('local_finalize_practice_run', '结算', language, PracticePlanRunSchema.extend({
    id: z.literal(runId), userId: owner, language: z.literal(language),
    status: z.literal('COMPLETED'), completedAt: z.string().datetime(),
  }), runId);
}

export function localAssemblePracticeRun(language: TargetLanguageCode, runId: string) {
  const id = z.string().min(1);
  const schema = z.object({
    run: PracticePlanRunSchema,
    blocks: z.array(z.object({ blockId: id, collectionId: id, itemCount: count.positive() })),
    totalItems: count,
    skippedBlocks: z.array(z.object({
      blockId: id, kind: id, reason: z.enum(['NEED_STUDY', 'LEVEL_GATE', 'NEED_LESSON']).optional(),
    })),
  }).refine(({run, blocks, totalItems, skippedBlocks}) => {
    const sizes = new Map(blocks.map(b => [b.blockId, b.itemCount]));
    const skipped = new Map(skippedBlocks.map(b => [b.blockId, b.kind]));
    return run.id === runId && run.userId === DEFAULT_USER_ID && run.language === language &&
      run.status === 'IN_PROGRESS' && !run.completedAt && uniqueIds(run.blocks) &&
      sizes.size === blocks.length && skipped.size === skippedBlocks.length &&
      new Set(blocks.map(b => b.collectionId)).size === blocks.length &&
      totalItems === blocks.reduce((sum, b) => sum + b.itemCount, 0) &&
      run.blocks.length === sizes.size + skipped.size && run.blocks.every(b => {
        const n = sizes.get(b.id);
        return n === undefined ? skipped.get(b.id) === b.kind : !skipped.has(b.id) && n <= b.count;
      });
  });
  return read('local_assemble_practice_run', '组题', language, schema, runId);
}

export function localPracticeRuns(language: TargetLanguageCode) {
  return read('local_practice_runs', '列表', language, z.array(PracticeRunHeaderSchema).refine(uniqueIds));
}

export function localPracticeRun(language: TargetLanguageCode, runId: string) {
  return read('local_practice_run', '进度', language, z.object({
    run: PracticePlanRunSchema.refine(r => r.id === runId && r.userId === DEFAULT_USER_ID && r.language === language),
    attempts: z.array(StoredPracticeAttemptSchema).refine(rows => uniqueIds(rows)
      && rows.every(a => a.runId === runId) && new Set(rows.map(a => a.itemId)).size === rows.length),
  }).refine(({ run, attempts }) => run.status !== 'IN_PROGRESS' ||
    attempts.every(a => a.gradingResult?.['source'] !== 'rule' || ruleAttempt.safeParse(a).success)), runId);
}

export async function localPracticeItems(language: TargetLanguageCode, runId: string) {
  const data = await read('local_practice_run_items', '题目', language, z.object({
    runId: z.literal(runId),
    items: z.array(PracticeRunItemSchema).refine(rows => new Set(rows.map(r => r.itemId)).size === rows.length),
  }), runId);
  return data.items;
}

type TemplateWrite =
  | { kind: 'save'; template: PracticePlanTemplate; previous: PracticePlanTemplate | null }
  | { kind: 'copy'; previous: PracticePlanTemplate; id: string }
  | { kind: 'toggle'; previous: PracticePlanTemplate; enabled: boolean };

function checkTemplateScope(language: TargetLanguageCode, row: PracticePlanTemplate) {
  if (row.userId !== DEFAULT_USER_ID || row.language !== language) {
    throw new Error('练习模板与当前档案或语种不符，请刷新后重试。');
  }
}

export async function localWriteTemplate(language: TargetLanguageCode, change: TemplateWrite) {
  if (change.previous) checkTemplateScope(language, change.previous);
  const source = change.kind === 'save' ? change.template : change.previous;
  checkTemplateScope(language, source);
  const raw = await invokeLocal('local_change_practice_template', { language, change });
  const result = z.object({
    userId: owner, language: z.literal(language), data: PracticePlanTemplateSchema,
  }).safeParse(raw);
  const invalid = '练习模板回执不匹配，请重新读取。';
  if (!result.success) throw new Error(invalid);
  const saved = result.data.data;
  const creating = change.kind === 'copy' || !change.previous;
  const expected = PracticePlanTemplateSchema.parse({
    ...source, updatedAt: saved.updatedAt, createdAt: creating ? saved.updatedAt : source.createdAt,
    ...(change.kind === 'save' && { revision: source.revision + 1 }),
    ...(change.kind === 'toggle' && { enabled: change.enabled }),
    ...(change.kind === 'copy' && {
      id: change.id, name: source.name + '（副本）', revision: 1, enabled: false,
      blocks: source.blocks.map((block, i) => ({ ...block, id: saved.blocks[i]?.id ?? block.id })),
    }),
  });
  if (!uniqueIds(saved.blocks) || !saved.updatedAt || JSON.stringify(saved) !== JSON.stringify(expected)
    || (change.kind === 'copy' && (saved.id === source.id
      || saved.blocks.some(block => source.blocks.some(b => b.id === block.id))))) throw new Error(invalid);
  return saved;
}

export async function localDeleteTemplate(language: TargetLanguageCode, previous: PracticePlanTemplate) {
  checkTemplateScope(language, previous);
  const raw = await invokeLocal('local_change_practice_template', { language, change: { kind: 'delete', previous } });
  const result = z.object({
    userId: owner, language: z.literal(language),
    data: z.object({ id: z.literal(previous.id), deleted: z.literal(true) }),
  }).safeParse(raw);
  if (!result.success) throw new Error('练习模板删除回执不匹配，请重新读取。');
}


export function localPracticeSummary(language: TargetLanguageCode, runId: string) {
  return read('local_practice_summary', '汇总', language,
    summary.refine(s => s.language === language && s.runId === runId), runId);
}
