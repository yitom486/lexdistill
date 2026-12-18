import { BusinessError } from '@lexdistill/shared';
import type { TargetLanguageCode } from '@lexdistill/protocol';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { studySources } from './study-sources.js';

export interface StudyScope { userId: string; language: TargetLanguageCode; threadId: string }
export interface Cloze {
  documentId: string;
  ref: string;
  quote: string;
  answer: string;
}
export interface Pending extends Cloze { id: number; changed: number }

const delayMs = 24 * 60 * 60 * 1000;
const identity = (scope: StudyScope): [string, string, string] => [scope.userId, scope.language, scope.threadId];
const target = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
const material = (value: string) => target(value).replace(/[\p{P}\p{Z}\s]/gu, '');
const invalid = (message: string) => new BusinessError('E_CLOZE_SCOPE', message, 'LEARNER_STATE');

export function createClozeStore(deps: RepoDeps) {
  const db = deps.sqlite;
  const pending = (scope: StudyScope) => db.query<Pending, [string, string, string]>(`
    SELECT id, document_id AS documentId, source_ref AS ref, quote, answer, changed_material AS changed
    FROM coach_cloze WHERE user_id=? AND language=? AND thread_id=? AND answered_at IS NULL
  `).get(...identity(scope));

  function source(scope: StudyScope, exercise: Cloze) {
    const { userId, language } = scope;
    const active = db.query('SELECT 1 FROM learner_profiles WHERE user_id=? AND target_language=?').get(userId, language);
    const [hit] = studySources(deps, userId, { language, documentId: exercise.documentId,
      sourceKind: undefined, offset: 0, limit: 1 }, exercise.quote, true);
    return active && hit?.ref === exercise.ref && hit.excerpt.includes(exercise.quote) ? hit : null;
  }

  function current(scope: StudyScope) {
    const row = pending(scope);
    return row && source(scope, row) ? row : null;
  }

  function verify(scope: StudyScope, exercise: Cloze) {
    const hit = source(scope, exercise);
    if (!hit) {
      throw invalid('学习语种或原文已变更，请重新选择例句。');
    }
    return hit.title;
  }

  // Only the latest answer per target can request a revisit. A successful delayed
  // exercise closes this reminder, without becoming independent assessment evidence.
  function due(scope: StudyScope) {
    if (current(scope)) return null;
    return db.query<{ target: string; answeredAt: number }, [string, string, string, number]>(`
      SELECT c.answer AS target, c.answered_at AS answeredAt FROM coach_cloze c
      WHERE user_id=? AND language=? AND thread_id=? AND answered_at<=?
        AND (changed_material=0 OR matches_original=0)
        AND NOT EXISTS (SELECT 1 FROM coach_cloze n WHERE n.user_id=c.user_id AND n.language=c.language
          AND n.thread_id=c.thread_id AND n.target_key=c.target_key AND n.id>c.id)
      ORDER BY c.answered_at, c.id LIMIT 1
    `).get(...identity(scope), Date.now() - delayMs);
  }

  function inspect(scope: StudyScope, exercise: Cloze) {
    const prior = db.query<{ answeredAt: number }, [string, string, string, string]>(`
      SELECT answered_at AS answeredAt FROM coach_cloze
      WHERE user_id=? AND language=? AND thread_id=? AND target_key=? AND answered_at IS NOT NULL
      ORDER BY id DESC LIMIT 1
    `).get(...identity(scope), target(exercise.answer));
    if (!prior || prior.answeredAt + delayMs > Date.now()) return false;
    const seen = db.query(`SELECT 1 FROM coach_cloze WHERE user_id=? AND language=? AND thread_id=?
      AND material_key=? LIMIT 1`).get(...identity(scope), material(exercise.quote));
    if (seen) throw invalid('这句话已练过，请换一个语境；缺少其他原句时说明材料不足。');
    return true;
  }

  function present(scope: StudyScope, exercise: Cloze) {
    return db.transaction(() => {
      const title = verify(scope, exercise);
      const previous = pending(scope);
      if (previous?.quote === exercise.quote && previous.answer === exercise.answer && previous.ref === exercise.ref && previous.documentId === exercise.documentId) return title;
      const changed = inspect(scope, exercise);
      if (previous) db.run('DELETE FROM coach_cloze WHERE id=? AND answered_at IS NULL', [previous.id]);
      db.run(`INSERT INTO coach_cloze (user_id,language,thread_id,document_id,source_ref,quote,answer,
        target_key,material_key,issued_at,changed_material) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [...identity(scope), exercise.documentId, exercise.ref, exercise.quote, exercise.answer,
          target(exercise.answer), material(exercise.quote), Date.now(), Number(changed)]);
      return title;
    }).immediate();
  }

  function answer(scope: StudyScope, id: number, response: string) {
    return db.transaction(() => {
      const row = pending(scope);
      if (!row || row.id !== id) throw invalid('本题已作答或已切换，请重新核对。');
      verify(scope, row);
      const matchesOriginal = target(response) === target(row.answer);
      const now = Date.now();
      db.run('UPDATE coach_cloze SET answered_at=?, matches_original=? WHERE id=? AND answered_at IS NULL',
        [now, Number(matchesOriginal), id]);
      return { kind: 'assisted', matchesOriginal, correctAnswer: row.answer, quote: row.quote,
        changedMaterial: !!row.changed,
        revisitAt: row.changed && matchesOriginal ? null : new Date(now + delayMs).toISOString(),
        guidance: '只核对是否符合原文。不同表达可能合理，请结合语境说明，不判定总体掌握度。' };
    }).immediate();
  }

  return { pending: current, due, inspect, present, answer };
}

export type ClozeStore = ReturnType<typeof createClozeStore>;
