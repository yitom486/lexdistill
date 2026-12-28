import { z } from 'zod';
import {
  BankAnswerTypeSchema, BankMaterialSchema, BankQuestionDraftSchema, GenerationBlueprintSchema,
  GenerationConfigSchema, GenerationRunLimitsSchema, GenerationTaskStatusSchema,
} from './question-generation.js';
import { ExerciseGradeSchema } from './textbook-practice.js';

const id = z.string().min(1).max(200);
const count = z.number().int().nonnegative();
const language = GenerationConfigSchema.innerType().shape.language;
const draft = BankQuestionDraftSchema.innerType();
const identity = z.object({id, language, materialId:id.nullable()}).strict();

// The frozen paper deliberately omits the live bank's history counters.
export const BankPaperSnapshotSchema = draft.merge(identity).extend({
  levelSource:z.literal('AI_ESTIMATE'), modelId:id, promptVersion:id, material:BankMaterialSchema.nullable(),
});
const [choice, blank, order, short, translation, writing] = draft.shape.answer.options;
const student = draft.pick({ category:true, targetLevel:true, difficultyTier:true, prompt:true, skillIds:true })
  .merge(identity).extend({
    answer:z.discriminatedUnion('type', [
      choice.pick({type:true,options:true}), blank.pick({type:true}), order.pick({type:true,chunks:true}),
      short.pick({type:true}), translation.pick({type:true,targetLanguage:true}),
      writing.pick({type:true,minWords:true,maxWords:true}),
    ]),
    material:z.union([BankMaterialSchema.options[0], BankMaterialSchema.options[1]
      .pick({type:true,title:true,mode:true}).extend({withTranscript:z.literal(false)})]).nullable(),
  });
const paper = z.object({paperId:id, title:draft.shape.prompt}).strict();
export const GenerationStudentPaperSchema = paper.extend({items:z.array(student).min(1).max(100)});
export const GenerationReviewPaperSchema = paper.extend({
  items:z.array(z.discriminatedUnion('reviewed', [
    z.object({id,reviewed:z.literal(false),question:student}).strict(),
    z.object({id,reviewed:z.literal(true),question:BankPaperSnapshotSchema}).strict(),
  ])).min(1).max(100),
});

const status = z.object({
  status:GenerationTaskStatusSchema, isExpired:z.boolean(), expiresAt:z.string().datetime(),
}).strict();
const summary = status.extend({
  taskId:id, language, targetLevel:draft.shape.targetLevel,
  usedQuestions:count, usedPapers:count, paperCount:count,
});
export const GenerationTaskListSchema = z.array(summary).max(50);
export const GenerationTaskSnapshotSchema = status.extend({
  binding:z.object({taskId:id,userId:id,sessionId:id,turnId:id}).strict(),
  config:GenerationConfigSchema, blueprint:GenerationBlueprintSchema.nullable(),
  runLimits:z.object({
    maxDurationMs:GenerationRunLimitsSchema.shape.maxDurationMs.removeDefault(),
    maxModelRounds:GenerationRunLimitsSchema.shape.maxModelRounds.removeDefault(),
    maxRepairAttempts:GenerationRunLimitsSchema.shape.maxRepairAttempts.removeDefault(),
  }).strict(), objective:z.string().max(2000).nullable(),
  usage:z.object({usedQuestions:count,usedPapers:count,usedAudio:count,usedAudioAttempts:count}).strict(),
  papers:z.array(paper.extend({questionIds:z.array(id).min(1).max(100)})).max(20),
  audio:z.array(z.object({materialId:id,mimeType:id,byteLength:count.positive()}).strict()).max(20),
});

export const GenerationRunStateSchema = z.object({
  taskId:id,status:GenerationTaskStatusSchema,running:z.boolean(),
  last:z.discriminatedUnion('status', [
    z.object({status:z.literal('COMPLETED'),paperId:id}).strict(),
    z.object({status:z.literal('FAILED'),code:id}).strict(),
  ]).nullable(),
}).strict().refine(row=>row.last?.status!=='COMPLETED'||row.status==='COMPLETED');
export type GenerationRunState=z.infer<typeof GenerationRunStateSchema>;
export const GenerationTaskCreatedSchema=z.object({taskId:id,binding:GenerationTaskSnapshotSchema.shape.binding})
  .strict().refine(row=>row.taskId===row.binding.taskId);
export const GenerationStartReceiptSchema=z.object({taskId:id,accepted:z.literal(true)}).strict();

export const BankSubmissionListSchema = z.array(z.object({
  submissionId:id,taskId:id,paperId:id,questionId:id,answerType:BankAnswerTypeSchema,
  userAnswer:z.string().min(1).max(10000),timeSpentMs:count.max(3600000),
  status:z.enum(['SUBMITTED','GRADED','GRADING_FAILED']),
  isCorrect:z.boolean().nullable(),score:z.number().min(0).max(1).nullable(),
  attemptId:z.string().nullable(),gradingError:z.string().nullable(),
  model:z.string().nullable(),adapter:z.string().nullable(),grading:ExerciseGradeSchema.nullable(),
}).strict());
