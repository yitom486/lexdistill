import type { TargetLanguageCode } from '@lexdistill/protocol';
import { DrizzleLearnerRepository } from '../../infrastructure/drizzle-learner-repository.js';

type Round = readonly [hoursAgo: number, firstItem: number, marks: string, help?: 'assisted' | 'unknown'];
type Scenario = {
  id: string;
  rounds: readonly Round[];
  supply?: number;
  // Daily recommendation, reason, focus basis, independent recent and previous sets.
  expected: readonly [string, string | null, string | null, string, string | null];
};

// Reference expectations are fixed independently of the runtime. Adjacent indices are distinct passages.
export const scenarios: readonly Scenario[] = [
  { id: 'assisted', rounds: [[48,0,'AAA','assisted']], expected: ['none',null,null,'0/0',null] },
  { id: 'unknown', rounds: [[48,0,'BBB','unknown']], expected: ['none',null,null,'0/0',null] },
  { id: 'small-sample', rounds: [[48,0,'B']], expected: ['ready','collect','recent','0/1',null] },
  { id: 'weak', rounds: [[2,0,'ABB']], expected: ['ready','practice','recent','1/3',null] },
  { id: 'no-level-substitution', supply: 5, rounds: [[2,0,'ABB']], expected: ['short','practice','recent','1/3',null] },
  { id: 'too-early', rounds: [[12,0,'AAB']], expected: ['waiting','retest','recent','2/3',null] },
  { id: 'due', rounds: [[25,0,'AAB']], expected: ['ready','retest','recent','2/3',null] },
  { id: 'corrected-only', rounds: [[60,0,'BBB'],[12,0,'AAA']], expected: ['waiting','transfer','recent','0/3',null] },
  { id: 'assisted-retry', rounds: [[96,0,'BBB'],[48,0,'AAA','assisted']], expected: ['ready','practice','recent','0/3',null] },
  { id: 'transfer-gap', rounds: [[120,0,'BBB'],[72,0,'AAA'],[24,3,'BBA']], expected: ['ready','transfer-practice','transfer','1/3','0/3'] },
  { id: 'retention-gap', rounds: [[120,0,'AAA'],[72,0,'BBA'],[24,3,'AAA']], expected: ['none',null,'retained','3/3','3/3'] },
  { id: 'repeated-miss', rounds: [[120,0,'BBB'],[72,0,'BBB']], expected: ['ready','recheck','corrected','0/3',null] },
  { id: 'one-retry', rounds: [[120,0,'BBB'],[72,0,'B']], expected: ['ready','recheck','recent','0/3',null] },
  { id: 'newer-set', rounds: [[120,0,'BBB'],[72,0,'BBB'],[24,3,'ABB']], expected: ['ready','practice','recent','1/3','0/3'] },
  { id: 'early-retry', rounds: [[48,0,'BBB'],[36,0,'BBB']], expected: ['ready','practice','recent','0/3',null] },
  { id: 'improved-once', rounds: [[96,0,'ABB'],[12,3,'AAA']], expected: ['waiting','retest','recent','3/3','1/3'] },
  { id: 'improved-twice', rounds: [[144,0,'ABB'],[96,3,'AAA'],[48,6,'BAA']], expected: ['none',null,'recent','2/3','3/3'] },
  { id: 'regressed', rounds: [[96,0,'AAA'],[12,3,'BBB']], expected: ['ready','practice','recent','0/3','3/3'] },
];

const tracks = {
  en: { skillId: 'en.reading.detail', level: 'B1', harder: 'B2', studyGoal: 'IELTS',
    prompt: 'Where is the meeting?', places: ['the station','the library','the park','the museum'],
    passage: (i: number, place: string) => 'Group ' + i + ' will meet at ' + place + '.' },
  ja: { skillId: 'jp.reading.detail', level: 'N3', harder: 'N2', studyGoal: 'JLPT_N3',
    prompt: 'どこに集合しますか。', places: ['駅','図書館','公園','博物館'],
    passage: (i: number, place: string) => '第' + i + '班は' + place + 'に集合します。' },
  ko: { skillId: 'ko.reading.detail', level: 'TOPIK_I', harder: 'TOPIK_II', studyGoal: 'TOPIK_I',
    prompt: '어디에서 만납니까?', places: ['역','도서관','공원','박물관'],
    passage: (i: number, place: string) => i + '조는 ' + place + '에서 만납니다.' },
} as const;
const ratio = (r: { correct: number; total: number }) => r.correct + '/' + r.total;

export async function evaluateTrajectory(language: TargetLanguageCode, scenario: Scenario) {
  const repo = new DrizzleLearnerRepository(':memory:');
  const db = repo.getRawDb();
  const user = 'synthetic-evaluation';
  try {
    const track = tracks[language];
    const updated = await repo.updateLearnerProfile(user, {
      targetLanguage: language, studyGoal: track.studyGoal, learnerLevel: 'ADVANCED',
    });
    if (!updated.ok) throw updated.error;
    const service = repo.assessment(user, language);
    const size = scenario.supply ?? 12;
    const rows = Array.from({ length: size + 3 }, (_, i) => {
      const place = track.places[i % 4]!;
      return { language, id: 'item-' + i, type: 'choice', skillId: track.skillId,
        level: i < size ? track.level : track.harder, passage: track.passage(i + 1, place),
        prompt: track.prompt, options: [place, track.places[(i + 1) % 4]!], answer: 'A', explanation: '仅供回放的判分依据' };
    });
    const file = { format: 'json' as const, rights: 'original' as const, label: '回放样本', url: null, text: JSON.stringify(rows) };
    service.commit(file, service.preview(file).token);
    const bank = service.library().items;
    const byId = new Map(bank.flatMap(item => item.origins.map(o => [o.externalId, o.id] as const)));
    const used = new Set<string>();
    const now = Date.now();
    for (const [index, [hours, first, marks, help]] of scenario.rounds.entries()) {
      const origins = Array.from(marks, (_, i) => byId.get('item-' + (first + i))!);
      origins.forEach(id => used.add(id));
      const paper = service.open({ requestId: 'round-' + index, mode: 'practice', origins });
      await service.answer(paper.id, { revision: 0, answers: [...marks], assistance: help ?? 'declared-solo' }, 'submit');
      const at = new Date(now - hours * 3600000).toISOString();
      db.run('UPDATE assessment_papers SET opened_at=?, submitted_at=? WHERE id=?', [at, at, paper.id]);
    }
    const { result } = service.todayPractice();
    const offer = result.state === 'suggested' ? result.plan : null;
    const group = repo.practiceHistory(user, language).groups[0];
    if (!group?.stage) throw new Error('缺少测试分项');
    const { recent, earlier, example } = group.stage;
    const context = example ? service.focusSnapshot(example).context : null;
    const observed: Scenario['expected'] = [offer?.status ?? result.state, offer?.reason ?? null, context?.profile.priority ?? null,
      ratio(recent), earlier ? ratio(earlier) : null];
    const visible = JSON.stringify({ context, result });
    const mismatchedItems = (offer?.items ?? []).filter(item => {
      const original = bank.find(q => q.origins.some(o => o.id === item.originId));
      return !original || original.level !== track.level || original.skillId !== track.skillId ||
        original.type !== 'choice' || used.has(item.originId);
    });
    return { observed, mismatchedItems, extraPapers: service.list().length - scenario.rounds.length,
      leaked: [user, track.prompt, rows[0]!.explanation, ...rows.map(r => r.passage)].some(value => visible.includes(value)) };
  } finally { db.close(); }
}
