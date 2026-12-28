import { BusinessError, err } from '@lexdistill/shared';
import type { TargetLanguageCode } from '@lexdistill/protocol';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { preparePractice, type PracticeSources } from './prepare-practice.js';
import { studySources } from './study-sources.js';
import { minimumSpacing, practiceGuidance, reviewOutlook, reviewTargets, type Review, type CoachEvidence } from '../study-review.js';
import { choicesSchema, selectedText, target, type Exercise } from '../study-exercise.js';

export interface StudyScope { userId: string; language: TargetLanguageCode; threadId: string }
export type Cloze = Exercise & { ref: string } & (
  | { documentId: string; newsTitle: null }
  | { documentId: null; newsTitle: string }
);
export type Pending = Cloze & { id: number; changed: number };

type Question = Exercise & { id: number };
type Outlook = ReturnType<typeof reviewOutlook> | { pending: true };
export interface CoachReader {
  pending(scope: StudyScope): Promise<Question | null>;
  outlook(scope: StudyScope): Promise<Outlook>;
  history(scope: StudyScope, targetKey: string, materialKey: string):
    Promise<{ last: Review | null; seen: boolean; asOf: number }>;
  used(scope: StudyScope, field: 'targets' | 'materials', keys: string[], current: () => boolean): Promise<boolean[]>;
}

const identity = (scope: StudyScope): [string, string, string] => [scope.userId, scope.language, scope.threadId];
const material = (value: string) => target(value).replace(/[\p{P}\p{Z}\s]/gu, '');
const invalid = (message: string) => new BusinessError('E_CLOZE_SCOPE', message, 'LEARNER_STATE');

export function createClozeStore(deps: RepoDeps, sources: PracticeSources, native: (user: string) => CoachReader | undefined) {
  const db = deps.sqlite;
  function pending(scope: StudyScope): Pending | null {
    const row = db.query<{
      id: number; documentId: string | null; newsTitle: string | null; ref: string;
      quote: string; answer: string; changed: number; choicesJson: string | null;
    }, [string, string, string]>(`
      SELECT id, document_id AS documentId, news_title AS newsTitle, source_ref AS ref, quote, answer,
        changed_material AS changed, choices_json AS choicesJson
      FROM coach_cloze WHERE user_id=? AND language=? AND thread_id=? AND answered_at IS NULL
    `).get(...identity(scope));
    if (!row) return null;
    const { documentId, newsTitle, choicesJson, ...data } = row;
    const choices = choicesJson === null ? null : choicesSchema.parse(JSON.parse(choicesJson));
    if (documentId !== null) return { ...data, documentId, newsTitle: null, choices };
    if (!newsTitle) throw invalid('缺少新闻出处。');
    return { ...data, documentId: null, newsTitle, choices };
  }

  function source(scope: StudyScope, exercise: Cloze) {
    const { userId, language } = scope;
    const active = db.query('SELECT 1 FROM learner_profiles WHERE user_id=? AND target_language=?').get(userId, language);
    if (!active) return null;
    if (exercise.documentId === null) return { title: exercise.newsTitle };
    // Recheck on the writer connection inside present/answer transactions.
    const [hit] = studySources(deps, userId, { language, documentId: exercise.documentId,
      sourceKind: undefined, offset: 0, limit: 1 }, exercise.quote, true);
    return hit?.ref === exercise.ref && hit.excerpt.includes(exercise.quote) ? hit : null;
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

  const evidenceQuery = `
    SELECT target_key AS key, answer AS target, answered_at AS answeredAt,
      matches_original AS matched, choices_json IS NOT NULL AS choice, changed_material AS changed
    FROM coach_cloze WHERE user_id=? AND language=? AND thread_id=? AND answered_at IS NOT NULL`;

  function outlook(scope: StudyScope) {
    if (current(scope)) return { pending: true } as const;
    const rows = db.query<CoachEvidence, [string, string, string]>(
      evidenceQuery + ' ORDER BY target_key, id'
    ).iterate(...identity(scope));
    return reviewOutlook(rows, Date.now());
  }

  function seen(scope: StudyScope, quote: string) {
    return !!db.query(`SELECT 1 FROM coach_cloze WHERE user_id=? AND language=? AND thread_id=?
      AND material_key=? LIMIT 1`).get(...identity(scope), material(quote));
  }

  function history(scope: StudyScope, answer: string) {
    const rows = db.query<CoachEvidence, [string, string, string, string]>(
      evidenceQuery + ' AND target_key=? ORDER BY id'
    ).iterate(...identity(scope), target(answer));
    const [latest] = reviewTargets(rows);
    return latest;
  }

  async function prepare(scope: StudyScope, due: Review[], skills: string[], active = () => true) {
    const reader = native(scope.userId);
    const candidates = due.length ? [] : skills.filter(name => name.trim() && name.length <= 80);
    let used: Set<string> | undefined;
    try {
      const practiced = reader
        ? await reader.used(scope, 'targets', candidates.map(target), active)
        : candidates.map(name => !!history(scope, name));
      const fresh = candidates.filter((_, i) => !practiced[i]);
      return await preparePractice(sources, scope, due, fresh, active, async quotes => {
        const keys = quotes.map(material);
        if (reader) return reader.used(scope, 'materials', keys, active);
        if (!used) {
          const rows = db.query<{ key: string }, [string, string, string]>(
            'SELECT material_key AS key FROM coach_cloze WHERE user_id=? AND language=? AND thread_id=?'
          ).iterate(...identity(scope));
          used = new Set(Array.from(rows, row => row.key));
        }
        return keys.map(key => used!.has(key));
      });
    } catch (error) {
      if (error instanceof BusinessError) return err(error);
      throw error;
    }
  }

  function check(last: { answeredAt: number; dueAt?: string } | null | undefined,
    automatic: boolean, reused: () => boolean, now: number) {
    if (automatic) {
      if (last?.dueAt && Date.parse(last.dueAt) > now) throw invalid('该目标还没到复习时间，请换一个目标。');
      if (reused()) throw invalid('自动带练需换一句未练过的原文。');
      return !!last;
    }
    if (!last || last.answeredAt + minimumSpacing > now) return false;
    if (reused()) throw invalid('这句话已练过，请换一个语境；缺少其他原句时说明材料不足。');
    return true;
  }

  // The writer must inspect the same snapshot it is about to modify.
  function inspect(scope: StudyScope, exercise: Cloze, automatic: boolean) {
    const last = automatic ? history(scope, exercise.answer) : db.query<{ answeredAt: number }, [string, string, string, string]>(`
      SELECT answered_at AS answeredAt FROM coach_cloze
      WHERE user_id=? AND language=? AND thread_id=? AND target_key=? AND answered_at IS NOT NULL
      ORDER BY id DESC LIMIT 1
    `).get(...identity(scope), target(exercise.answer));
    return check(last, automatic, () => seen(scope, exercise.quote), Date.now());
  }

  async function preview(scope: StudyScope, exercise: Cloze, automatic = false) {
    const reader = native(scope.userId);
    if (!reader) return inspect(scope, exercise, automatic);
    const receipt = await reader.history(scope, target(exercise.answer), material(exercise.quote));
    return check(receipt.last, automatic, () => receipt.seen, receipt.asOf);
  }

  function present(scope: StudyScope, exercise: Cloze, automatic = false) {
    return db.transaction(() => {
      const title = verify(scope, exercise);
      const previous = pending(scope);
      if (previous?.quote === exercise.quote && previous.answer === exercise.answer &&
          previous.ref === exercise.ref && previous.documentId === exercise.documentId &&
          JSON.stringify(previous.choices) === JSON.stringify(exercise.choices)) return title;
      const changed = inspect(scope, exercise, automatic);
      if (previous) db.run('DELETE FROM coach_cloze WHERE id=? AND answered_at IS NULL', [previous.id]);
      db.run(`INSERT INTO coach_cloze (user_id,language,thread_id,document_id,source_ref,quote,answer,
        target_key,material_key,issued_at,changed_material,news_title,choices_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [...identity(scope), exercise.documentId, exercise.ref, exercise.quote, exercise.answer,
          target(exercise.answer), material(exercise.quote), Date.now(), Number(changed),
          exercise.newsTitle, exercise.choices ? JSON.stringify(exercise.choices) : null]);
      return title;
    }).immediate();
  }

  function answer(scope: StudyScope, id: number, response: string) {
    return db.transaction(() => {
      const row = pending(scope);
      if (!row || row.id !== id) throw invalid('本题已作答或已切换，请重新核对。');
      verify(scope, row);
      const selected = selectedText(row, response);
      const matchesOriginal = target(selected) === target(row.answer);
      const now = Date.now();
      db.run('UPDATE coach_cloze SET answered_at=?, matches_original=? WHERE id=? AND answered_at IS NULL',
        [now, Number(matchesOriginal), id]);
      const next = history(scope, row.answer);
      if (!next) throw invalid('无法核对本次练习记录。');
      return { kind: 'assisted', format: row.choices ? 'choice' : 'cloze', selected, matchesOriginal, correctAnswer: row.answer, quote: row.quote,
        changedMaterial: !!row.changed,
        revisitAt: next.dueAt, nextStrategy: next.strategy, effect: next.effect, nextLesson: practiceGuidance(next),
        guidance: '只核对是否符合原文。不同表达可能合理，请结合语境说明，不判定总体掌握度。' };
    }).immediate();
  }

  return {
    async pending(scope: StudyScope): Promise<Question | null> {
      const reader = native(scope.userId);
      return reader ? reader.pending(scope) : current(scope);
    },
    async outlook(scope: StudyScope): Promise<Outlook> {
      const reader = native(scope.userId);
      return reader ? reader.outlook(scope) : outlook(scope);
    },
    prepare, inspect: preview, present, answer,
  };
}

export type ClozeStore = ReturnType<typeof createClozeStore>;
