/** Preserve identifier separators and suffixes. Never match a prefix of 2.10, 2A or 2/3. */
function form(text:string) {
  return text.normalize('NFKC').trim().toUpperCase().replaceAll('課','课').replaceAll('練習','练习').replace(/[—–−]/g,'-');
}

export const printedLabel = (text:string) => form(text).replace(/\s+/g,'');
const lesson = /(?:第\s*\d+\s*(?:课|章|单元)|(?:LESSON|UNIT|CHAPTER|MODULE)\s*\d+(?:[.-]\d+)*[A-Z]?|(?:제\s*)?\d+\s*(?:과|장|단원))(?=$|\s|[:(•、]|\.(?!\d))/u;
const group = /(?:练习|問題|EXERCISE|PRACTICE|연습(?:\s*문제)?|활동|문제)\s*(?:[IVX]+(?:\s*-\s*\d+)?|\d+(?:[.-]\d+)*[A-Z]?|[A-Z])(?=$|\s|参考答案|解答|정답|[:(•、]|\.(?!\d))/u;

export function printedHeadings(title:string) {
  const text = form(title);
  return { lesson:text.match(lesson)?.[0], group:text.match(group)?.[0] };
}

function sequence(text:string) {
  const markers = Array.from(text.matchAll(/\(\s*(\d+)\s*\)|(?:^|\s)(\d+)([.)、])(?!\d)/gu));
  const first = Number(markers[0]?.[1] ?? markers[0]?.[2]);
  if (!Number.isSafeInteger(first) || first < 1 || markers.some((m,i) =>
    m[3] !== markers[0]?.[3] || Number(m[1] ?? m[2]) !== first+i)) return null;
  return {first,count:markers.length};
}

export function printedLayout(chapterTitle:string, prompt:string) {
  const chapter = form(chapterTitle);
  const id = chapter.match(lesson);
  if (!id || id.index !== 0) return null;
  // Keep circled boundaries before NFKC erases them.
  const text = form(prompt.replace(/[①-⑳]/gu, c => ' ('+(c.charCodeAt(0)-0x245f)+') '));
  const named = text.match(/^\[([^\]\r\n]{1,80})\][ \t]*(?:\r?\n|:)/u);
  const numbered = text.match(group);
  const label = named?.[1]?.trim() || (numbered?.index === 0 ? numbered[0] : undefined);
  // Missing metadata may be supplied during review, malformed identifiers must not be replaced.
  if (!label && /^(?:\[|练习|問題|EXERCISE\b|PRACTICE\b|연습|활동|문제)/u.test(text)) return null;
  const body = text.slice(named?.[0].length ?? numbered?.[0].length ?? 0);
  if (group.test(body)) return null;
  const numbers = sequence(body);
  if (!numbers) return null;
  return {lesson:printedLabel(id[0]),group:label ? (named ? label : printedLabel(label)) : null,...numbers};
}
