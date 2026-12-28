import { Database } from 'bun:sqlite';
import { minimumSpacing as day, reviewOutlook, reviewTargets, type CoachEvidence } from '../../../apps/gateway/src/modules/library/study-review.js';

const db = new Database(process.argv[2]!);
const user = 'student_web_01';
const now = new Date(2026, 2, 6, 16).getTime();
const days = Array.from({ length: 10 }, (_, i) => new Date(2026, 2, 6 + i).getTime());
const calendar = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' });
const rows: CoachEvidence[] = [];
function seed(key: string, ago: number, signals: string) {
  for (const [i, signal] of [...signals].entries()) {
    const answeredAt = now - (ago + signals.length - i - 1) * day;
    const matched = Number(signal !== '-');
    const choice = Number(signal === '?');
    const changed = Number(i > 0 && signal !== '=');
    db.run(`INSERT INTO coach_cloze(user_id,language,thread_id,news_title,source_ref,quote,answer,
      target_key,material_key,issued_at,answered_at,matches_original,changed_material,choices_json)
      VALUES (?,'en','thread','News','link',?,?,?,?,?,?,?,?,?)`,
      [user, 'Private quotation ' + key, key, key, 'used-' + key, answeredAt - 1, answeredAt,
        matched, changed, choice ? JSON.stringify(['one', 'two', key]) : null]);
    rows.push({ key, target: key, answeredAt, matched, choice, changed });
  }
}
// Plus and minus are cloze results, ? recognition, = a same-material correction.
seed('alpha', 0, '+++');
seed('beta', 8, '--');
seed('contrast', 1, '+-?-');
seed('delta', 0, '+-+');
seed('echo', 0, '++-');
seed('floor', 0, '+=');
seed('gamma', 0, '++');
seed('hotel', 20, '+');
seed('india', 8, '?');
seed('january', 8, '-');
seed('later', 0, '++++');
for (let i = 0; i < 8; i++) seed('word' + i, -i, '+');
db.close();
const outlook = reviewOutlook(rows, now)!;
const { timeZone, upcomingByDay, ...rest } = outlook;
console.log(JSON.stringify({ now, days, reviews: [...reviewTargets(rows)], outlook: { ...rest,
  upcomingByDay: upcomingByDay.map(({ day, count }) => ({ start: days.find(d => calendar.format(d) === day), count })) } }));
