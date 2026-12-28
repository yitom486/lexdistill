import { QuizGradingResultSchema, type QuizGradingResult, type TargetLanguageCode } from '@lexdistill/protocol';
import type { MistakeEntry } from '@lexdistill/learner-core';
import { fingerprintCanonical } from '@lexdistill/storage-sqlite';
import { BusinessError } from '@lexdistill/shared';
import type { DesktopStudy } from '../../../infrastructure/desktop-study-plan.js';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';

type Row = { fingerprint: string; grade_json: string | null; completed: number };
export type WritingInput = Readonly<Record<string, string | undefined>> & { questionId: string; userSubmission: string };
export type Grader = { skillId: string; modelId: string; gradedAt: string; rubricVersion: 'textbook-grade-v1' };
type GradeContext = {
  user_id: string; request_id: string; language: string; skill_id: string;
  graded_at: string; model_id: string; rubric_version: string; integrity_hash: string;
};

function invalid(): never {
  throw new BusinessError('E_EVIDENCE_INVALID', '部分写作批改回执无法核验，未使用这些记录。', 'DATABASE');
}

// The checksum detects inconsistent local records. It is not a signature.
function gradeHash(meta: Omit<GradeContext, 'integrity_hash'>, fingerprint: string, gradeJson: string) {
  return fingerprintCanonical({ meta, fingerprint, gradeJson });
}

function verifiedGrade(row: Row, context: GradeContext) {
  const { integrity_hash, ...meta } = context;
  if (!row.grade_json || gradeHash(meta, row.fingerprint, row.grade_json) !== integrity_hash ||
      meta.rubric_version !== 'textbook-grade-v1' || !Number.isFinite(Date.parse(meta.graded_at)) ||
      new Date(meta.graded_at).toISOString() !== meta.graded_at) invalid();
  const result = QuizGradingResultSchema.parse(JSON.parse(row.grade_json));
  if (!Number.isInteger(result.score) || result.isCorrect !== (result.score >= 80) ||
      result.mistakeRecorded === result.isCorrect) invalid();
  return result;
}

export class WritingReceipts {
  constructor(
    private readonly sqlite: RepoDeps['sqlite'],
    private readonly insertMistake: (mistake: MistakeEntry, language: string) => void,
    private readonly native?: (userId: string) => DesktopStudy['grading'] | undefined,
  ) {}

  // Expose only the metadata needed for practice history. Never export an answer or feedback.
  forHistory(userId: string, language: TargetLanguageCode) {
    const rows = this.sqlite.query<GradeContext & Row, [string, string]>(`
      SELECT c.*, r.fingerprint, r.grade_json, r.completed
      FROM writing_grade_context c JOIN writing_receipts r
        ON c.user_id=r.user_id AND c.request_id=r.request_id
      WHERE c.user_id=? AND c.language=? AND r.completed=1
    `).all(userId, language);
    return rows.map(({ fingerprint, grade_json, completed, ...context }) => {
      const { score } = verifiedGrade({ fingerprint, grade_json, completed }, context);
      return {
        requestId: context.request_id, day: context.graded_at.slice(0, 10), skillId: context.skill_id,
        writing: { score, modelId: context.model_id, rubricVersion: context.rubric_version },
      };
    });
  }

  forSubmission(userId: string, requestId: string, language: TargetLanguageCode, input: WritingInput) {
    const bridge = this.native?.(userId);
    if (bridge) return bridge.writing(requestId, language, input);
    const { sqlite } = this;
    const fingerprint = fingerprintCanonical({ language, input });
    const key = [userId, requestId, fingerprint] as const;
    const read = () => {
      const row = sqlite.query('SELECT * FROM writing_receipts WHERE user_id=? AND request_id=?')
        .get(userId, requestId) as Row | null;
      if (row && row.fingerprint !== fingerprint) {
        throw new BusinessError('E_WRITING_CONFLICT', '提交编号已绑定其他作答，请核对原题和答案。', 'VALIDATION');
      }
      return row;
    };
    const uncertain = () => new BusinessError('E_WRITING_UNCONFIRMED',
      '原批改尚未确认，请稍后核对。不会重复提交给模型。', 'AGENT_RUNTIME', true);

    return {
      // 先持久化模型回执。错题写入失败时，仅重试本地事务。
      recover: (makeMistake: (result: QuizGradingResult) => MistakeEntry) => sqlite.transaction(() => {
        const row = read();
        if (!row) return null;
        if (!row.grade_json) throw uncertain();
        const context = sqlite.query<GradeContext, [string, string]>(
          'SELECT * FROM writing_grade_context WHERE user_id=? AND request_id=?').get(userId, requestId);
        if (context && context.language !== language) invalid();
        const result = context ? verifiedGrade(row, context) : QuizGradingResultSchema.parse(JSON.parse(row.grade_json));
        if (!row.completed) {
          if (result.mistakeRecorded) this.insertMistake(makeMistake(result), language);
          sqlite.query('UPDATE writing_receipts SET completed=1 WHERE user_id=? AND request_id=? AND fingerprint=?').run(...key);
        }
        return result;
      }).immediate(),
      claim: () => {
        const inserted = sqlite.query(`INSERT INTO writing_receipts (user_id,request_id,fingerprint)
          VALUES (?,?,?) ON CONFLICT(user_id,request_id) DO NOTHING`).run(...key);
        if (!inserted.changes) {
          read();
          throw uncertain();
        }
      },
      releaseFailed: () => {
        sqlite.query('DELETE FROM writing_receipts WHERE user_id=? AND request_id=? AND fingerprint=? AND grade_json IS NULL').run(...key);
      },
      stage: (result: QuizGradingResult, grader: Grader) => sqlite.transaction(() => {
        const gradeJson = JSON.stringify(result);
        const saved = sqlite.query(`UPDATE writing_receipts SET grade_json=?
          WHERE user_id=? AND request_id=? AND fingerprint=? AND grade_json IS NULL`).run(gradeJson, ...key);
        if (!saved.changes) throw uncertain();
        const meta = {
          user_id: userId, request_id: requestId, language, skill_id: grader.skillId,
          graded_at: grader.gradedAt, model_id: grader.modelId, rubric_version: grader.rubricVersion,
        };
        sqlite.query(`INSERT INTO writing_grade_context
          (user_id,request_id,language,skill_id,graded_at,model_id,rubric_version,integrity_hash)
          VALUES (?,?,?,?,?,?,?,?)`).run(userId, requestId, language, grader.skillId, meta.graded_at,
            grader.modelId, grader.rubricVersion, gradeHash(meta, fingerprint, gradeJson));
      }).immediate(),
    };
  }
}
