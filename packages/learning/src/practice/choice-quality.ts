import type { AssessmentContent } from '@lexdistill/protocol';

export function normalizedAssessmentText(text: string) {
  return text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
}

// Deliberately narrow. Only classify standalone replies to direct reading questions.
// Unknown phrases (including combined time/place phrases) require human review.
const place = /^(?:(?:at|from|near|by|in|outside|inside|to) )?(?:the |a |an )?(?:[a-z'-]+ ){0,3}(?:gate|entrance|station|hall|pier|park|library|museum|office|cafe|school|studio|airport|hotel|theatre|theater|room|exit|bridge|beach|garden|building|platform)$/;
const weekday = /^(?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?$/;
const clock = /^(?:at )?(?:noon|midnight|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2}(?::\d\d)?)(?: ?(?:[ap]\.?m|o['’]clock))?)$/;

// The desktop catalog also consumes these patterns. All inputs are normalized before matching.
export const categories = {
  en: {
    place, weekday, clock,
    direct: /^(?:when|where|what time) (?:do|does|did|is|are|was|were|will|can|should|must|has|have) /,
    indirect: /\b(?:when|where|or|what time)\b/,
    where: /^where /, time: /^what time /,
  },
  ja: {
    marker: /どこ|いつ|何時/g,
    direct: /か[?。]?$/, indirect: /または|あるいは|だれ|誰|どう|なぜ|何(?:$|[^時])|どの/,
    where: /どこ(?:で|に|へ|から)/, when: /いつ(?:です|から|始|開)/, time: /何時(?:に|から|まで|です)/,
    place: /^(?:駅|駅前|図書館|博物館|美術館|学校|公園|空港|教室|市役所|会議室|体育館|正門|入口|出口)(?:に|で|へ|から)?$/,
    weekday: /^[月火水木金土日]曜日(?:に)?$/,
    clock: /^(?:正午|(?:午前|午後)?\s*(?:[0-9一二三四五六七八九十]{1,3}時(?:半|[0-9一二三四五六七八九十]{1,3}分)?|\d{1,2}:\d{2}))(?:に)?$/,
  },
  ko: {
    marker: /어디|언제|몇 ?시/g,
    direct: /(?:까|요)\??$/, indirect: /또는|혹은|누구|무엇|어떻게|왜|어떤/,
    where: /어디(?:에서|에|로|입니까|예요)/, when: /언제(?: |입니까|예요|부터)/, time: /몇 ?시(?:에|입니까|예요|부터)/,
    place: /^(?:역|도서관|박물관|미술관|학교|공원|공항|교실|시청|회의실|체육관|정문|입구|출구)(?:에서|에|으로|로)?$/,
    weekday: /^[월화수목금토일]요일(?:에)?$/,
    clock: /^(?:정오|(?:오전|오후)? ?(?:(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열(?: ?[한두])?|\d{1,2}) ?시(?: ?(?:반|\d{1,2}분))?|\d{1,2}:\d{2}))(?:에)?$/,
  },
};

function questionKind(prompt: string, rules: typeof categories[keyof typeof categories]) {
  if (!rules.direct.test(prompt)) return null;
  if ('marker' in rules) {
    if (prompt.match(rules.marker)?.length !== 1 || rules.indirect.test(prompt)) return null;
    if (rules.when.test(prompt)) return 'when';
  } else if (rules.indirect.test(prompt.slice(prompt.indexOf(' ') + 1))) return null;
  if (rules.where.test(prompt)) return 'where';
  if (rules.time.test(prompt)) return 'clock';
  return 'marker' in rules ? null : 'when';
}

export function choiceConflict(q: AssessmentContent): string | null {
  if (q.type !== 'choice') return null;
  const rules = q.skillId.startsWith('en.reading.') ? categories.en : q.skillId.startsWith('jp.reading.') ? categories.ja
    : q.skillId.startsWith('ko.reading.') ? categories.ko : null;
  if (!rules) return null;
  const prompt = normalizedAssessmentText(q.prompt);
  if (/[?。].+/.test(prompt)) return null;
  const question = questionKind(prompt, rules);
  if (!question) return null;
  const options = q.options.map(o => normalizedAssessmentText(o).replace(/[.!。]$/, ''));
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
