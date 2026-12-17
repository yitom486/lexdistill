import type { AssessmentContent } from '@lexdistill/protocol';
import { normalized } from './item-versions.js';

// Deliberately narrow. Only classify standalone replies to direct reading questions.
// Unknown phrases (including combined time/place phrases) require human review.
const place = /^(?:(?:at|from|near|by|in|outside|inside|to) )?(?:the |a |an )?(?:[a-z'-]+ ){0,3}(?:gate|entrance|station|hall|pier|park|library|museum|office|cafe|school|studio|airport|hotel|theatre|theater|room|exit|bridge|beach|garden|building|platform)$/;
const weekday = /^(?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?$/;
const clock = /^(?:at )?(?:noon|midnight|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2}(?::\d\d)?)(?: ?(?:[ap]\.?m|o['’]clock))?)$/;

type Question = 'where' | 'when' | 'clock';
type Categories = {
  question: (prompt: string) => Question | null;
  place: RegExp; weekday: RegExp; clock: RegExp;
};

const english: Categories = {
  place, weekday, clock,
  question(prompt) {
    if (!/^(?:when|where|what time) (?:do|does|did|is|are|was|were|will|can|should|must|has|have) /.test(prompt) ||
        /\b(?:when|where|or|what time)\b/.test(prompt.slice(prompt.indexOf(' ') + 1))) return null;
    return prompt.startsWith('where ') ? 'where' : prompt.startsWith('what time ') ? 'clock' : 'when';
  },
};

const japanese: Categories = {
  question(prompt) {
    if ((prompt.match(/どこ|いつ|何時/g)?.length ?? 0) !== 1) return null;
    if (!/か[?。]?$/.test(prompt) || /または|あるいは|だれ|誰|どう|なぜ|何(?!時)|どの/.test(prompt)) return null;
    const words = prompt.match(/どこ(?=で|に|へ|から)|いつ(?=です|から|始|開)|何時(?=に|から|まで|です)/g);
    if (words?.length !== 1) return null;
    return words[0] === 'どこ' ? 'where' : words[0] === '何時' ? 'clock' : 'when';
  },
  place: /^(?:駅|駅前|図書館|博物館|美術館|学校|公園|空港|教室|市役所|会議室|体育館|正門|入口|出口)(?:に|で|へ|から)?$/,
  weekday: /^[月火水木金土日]曜日(?:に)?$/,
  clock: /^(?:正午|(?:午前|午後)?\s*(?:[0-9一二三四五六七八九十]{1,3}時(?:半|[0-9一二三四五六七八九十]{1,3}分)?|\d{1,2}:\d{2}))(?:に)?$/,
};

const korean: Categories = {
  question(prompt) {
    if ((prompt.match(/어디|언제|몇 ?시/g)?.length ?? 0) !== 1) return null;
    if (!/(?:까|요)\??$/.test(prompt) || /또는|혹은|누구|무엇|어떻게|왜|어떤/.test(prompt)) return null;
    const words = prompt.match(/어디(?=에서|에|로|입니까|예요)|언제(?= |입니까|예요|부터)|몇 ?시(?=에|입니까|예요|부터)/g);
    if (words?.length !== 1) return null;
    return words[0] === '어디' ? 'where' : words[0] === '언제' ? 'when' : 'clock';
  },
  place: /^(?:역|도서관|박물관|미술관|학교|공원|공항|교실|시청|회의실|체육관|정문|입구|출구)(?:에서|에|으로|로)?$/,
  weekday: /^[월화수목금토일]요일(?:에)?$/,
  clock: /^(?:정오|(?:오전|오후)? ?(?:(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열(?: ?[한두])?|\d{1,2}) ?시(?: ?(?:반|\d{1,2}분))?|\d{1,2}:\d{2}))(?:에)?$/,
};

export function choiceConflict(q: AssessmentContent): string | null {
  if (q.type !== 'choice') return null;
  const rules = q.skillId.startsWith('en.reading.') ? english : q.skillId.startsWith('jp.reading.') ? japanese
    : q.skillId.startsWith('ko.reading.') ? korean : null;
  if (!rules) return null;
  const prompt = normalized(q.prompt);
  if (/[?。].+/.test(prompt)) return null;
  const question = rules.question(prompt);
  if (!question) return null;
  const options = q.options.map(o => normalized(o).replace(/[.!。]$/, ''));
  for (const [i, option] of options.entries()) {
    const label = '选项 ' + String.fromCharCode(65 + i);
    if (question === 'where' && (rules.weekday.test(option) || rules.clock.test(option))) {
      return '题干问地点，' + label + ' 只给出了时间。';
    }
    if (question !== 'where' && rules.place.test(option)) return '题干问时间，' + label + ' 只给出了地点。';
    if (question === 'clock' && rules.weekday.test(option)) return '题干问具体时刻，' + label + ' 只给出了星期。';
  }
  return null;
}
