import { BusinessError, err, ok } from '@lexdistill/shared';
import type { StudySourceRepository, StudyWindow } from '../ports.js';
import type { Review } from '../study-review.js';
import { canBlank, target } from '../study-exercise.js';
import type { StudyScope } from './coach-cloze.js';

export type PracticeSources = Pick<StudySourceRepository, 'studySources' | 'studyWindows'>;

function* sentences(language: string, focus: string, windows: StudyWindow[]) {
  const segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
  const needle = focus.toLowerCase();
  for (const row of windows) {
    if (row.kind === 'knowledge') continue;
    for (const { segment, index } of segmenter.segment(row.excerpt)) {
      if ((!index && row.clippedStart) || (row.clippedEnd && index + segment.length === row.excerpt.length)) continue;
      const quote = segment.trim();
      if (quote.length > 360 || quote.length < 3 || quote.includes('____')) continue;
      const start = quote.toLowerCase().indexOf(needle);
      if (start < 0) continue;
      const end = start + focus.length;
      const answer = quote.slice(start, end);
      if (target(answer) !== target(focus) || !canBlank(quote, answer)) continue;
      // Do not blank an English substring inside an unrelated word. CJK particles can adjoin their hosts.
      if (language === 'en' && (/[\p{L}\p{N}]$/u.test(quote.slice(0, start)) ||
          /^[\p{L}\p{N}]/u.test(quote.slice(end)))) continue;
      yield { documentId: row.documentId, quote, answer };
    }
  }
}

// Read-only. A model still chooses distractors and must verify the exact text through learning.library.
// Use only the bounded due list, never reach ahead into the future to fill an empty slot.
export async function preparePractice(
  repo: PracticeSources, scope: StudyScope, due: Review[], skills: string[],
  current: () => boolean, seen: (quotes: string[]) => Promise<boolean[]>
) {
  const expired = () => err(new BusinessError('E_CLOZE_SCOPE', '本轮选句已结束。', 'LEARNER_STATE'));
  if (!current()) return expired();
  const { userId, language } = scope;
  const filter = { language, documentId: undefined, sourceKind: undefined, limit: 8, offset: 0 };
  const find = async (focus: string) => {
    const rows = await repo.studyWindows(userId, filter, focus);
    if (!current()) return expired();
    if (!rows.ok) return rows;
    const examples = [...sentences(language, focus, rows.value)];
    if (!examples.length) return ok(undefined);
    const used = await seen(examples.map(example => example.quote));
    if (!current()) return expired();
    return ok(examples.find((_, i) => !used[i]));
  };
  if (!due.length) {
    for (const name of skills) {
      const example = await find(name.trim());
      if (!example.ok) return example;
      if (example.value) return ok({ kind: 'focus', ...example.value, format: 'cloze' } as const);
    }
    const rows = await repo.studySources(userId, filter, '');
    if (!current()) return expired();
    if (!rows.ok) return rows;
    const sources = rows.value.filter(row => row.excerpt.trim()).slice(0, 3)
      .map(({ documentId, title, excerpt }) => ({ documentId, title, excerpt }));
    return sources.length ? ok({ kind: 'explore', sources,
      guidance: '结合技能或专题挑选合适原句。仅作辅助诊断，不能把样例当成薄弱证据。避开未到期目标。' } as const)
      : ok({ kind: 'unavailable', checked: 0, guidance: '本地未找到示例。可请学习者提供材料，获准后再查新闻。' } as const);
  }
  for (const [skipped, item] of due.entries()) {
    const example = await find(item.target);
    if (!example.ok) return example;
    if (example.value) return ok({ kind: 'review', ...example.value, format: item.format, skipped } as const);
  }
  return ok({ kind: 'unavailable', checked: due.length,
    guidance: '候选资料中未找到合适新句。说明缺口，可继续检索或经同意查新闻，不复用旧句、不提前复测。' } as const);
}
