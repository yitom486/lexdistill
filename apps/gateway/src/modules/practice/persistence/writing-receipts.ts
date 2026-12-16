import { QuizGradingResultSchema, type QuizGradingResult } from '@lexdistill/protocol';
import type { MistakeEntry } from '@lexdistill/learner-core';
import { fingerprintCanonical } from '@lexdistill/storage-sqlite';
import { BusinessError } from '@lexdistill/shared';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';

type Row = { fingerprint: string; grade_json: string | null; completed: number };

export class WritingReceipts {
  constructor(
    private readonly sqlite: RepoDeps['sqlite'],
    private readonly insertMistake: (mistake: MistakeEntry, language: string) => void,
  ) {}

  forSubmission(userId: string, requestId: string, language: string, input: unknown) {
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
        const result = QuizGradingResultSchema.parse(JSON.parse(row.grade_json));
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
      stage: (result: QuizGradingResult) => {
        const saved = sqlite.query(`UPDATE writing_receipts SET grade_json=?
          WHERE user_id=? AND request_id=? AND fingerprint=? AND grade_json IS NULL`).run(JSON.stringify(result), ...key);
        if (!saved.changes) throw uncertain();
      },
    };
  }
}
