import { and, desc, eq, max } from 'drizzle-orm';
import { studyGoalLanguage, ExamBoardSchema, ExamCommandSchema, ExamReceiptSchema, type ExamCommand, type ExamGoal } from '@lexdistill/protocol';
import { BusinessError } from '@lexdistill/shared';
import { examAttempts as attempts, learnerLanguageProfiles as profiles } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { assessExam, examQuestions } from '../domain/exam-practice.js';

type Db = RepoDeps['db'];
const invalid = () => new BusinessError('E_EXAM_STALE', '题目或轮次已变化，请刷新专项练习。', 'VALIDATION');
function profile(db: Db, userId: string, goal: ExamGoal) {
  const language = studyGoalLanguage(goal);
  if (!language) throw invalid();
  const row = db.select({ target: profiles.examTargetScore }).from(profiles).where(and(
    eq(profiles.userId, userId), eq(profiles.language, language), eq(profiles.studyGoal, goal),
  )).get();
  if (!row) throw new BusinessError('E_EXAM_GOAL', '当前语种的备考目标已变化，请刷新学习档案。', 'VALIDATION');
  return row;
}

function scope(userId: string, goal: ExamGoal) {
  return and(eq(attempts.userId, userId), eq(attempts.goal, goal));
}

function read(row: typeof attempts.$inferSelect) {
  const receipt = ExamReceiptSchema.parse(JSON.parse(row.receiptJson));
  if (receipt.item.id !== row.itemId || receipt.item.goal !== row.goal || receipt.round !== row.round) throw invalid();
  return receipt;
}

export function examBoard({ db }: RepoDeps, userId: string, goal: ExamGoal) {
  const { target } = profile(db, userId, goal);
  const last = db.select({ id: attempts.itemId, round: max(attempts.round).as('last_round') })
    .from(attempts).where(scope(userId, goal)).groupBy(attempts.itemId).as('last');
  const latest = db.select({ row: attempts }).from(attempts)
    .innerJoin(last, and(eq(attempts.itemId, last.id), eq(attempts.round, last.round)))
    .where(scope(userId, goal)).all().map(({ row }) => read(row));
  const items = examQuestions.filter(q => q.item.goal === goal).map(q => q.item);
  return ExamBoardSchema.parse({ goal, target, items, latest });
}

export function examReview({ db }: RepoDeps, userId: string, goal: ExamGoal, itemId: string, round: number) {
  const row = db.select().from(attempts).where(and(scope(userId, goal),
    eq(attempts.itemId, itemId), eq(attempts.round, round))).get();
  if (!row) throw invalid();
  return read(row);
}

export function submitExam({ db }: RepoDeps, userId: string, goal: ExamGoal, input: ExamCommand) {
  const command = ExamCommandSchema.parse(input);
  const { itemId, round } = command;
  return db.transaction(tx => {
    profile(tx, userId, goal);
    const where = and(scope(userId, goal), eq(attempts.itemId, itemId));
    const existing = tx.select().from(attempts).where(and(where, eq(attempts.round, round))).get();
    if (existing) {
      const receipt = read(existing);
      if (JSON.stringify(receipt.response) !== JSON.stringify(command.response)) throw invalid();
      return receipt;
    }
    const last = tx.select({ round: attempts.round }).from(attempts).where(where).orderBy(desc(attempts.round)).get();
    const question = examQuestions.find(q => q.item.id === itemId && q.item.goal === goal);
    if (!question || round !== (last?.round ?? 0) + 1) throw invalid();
    const receipt = assessExam(question, command);
    tx.insert(attempts).values({ userId, goal, itemId, round, receiptJson: JSON.stringify(receipt) }).run();
    return receipt;
  }, { behavior: 'immediate' });
}
