import type { AssessmentContent, AssessmentProvenance } from '@lexdistill/protocol';
import { choiceConflict } from './choice-quality.js';

// Compare visible text without changing stored questions, grading keys or case-sensitive exercises.
function visible(value: string) {
  return value.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').trim().replace(/\s+/gu, ' ');
}

export const keyLabel = /(?:^|[\s?。.!\[(])(?:correct answer|answer key|answer|正解|正确答案|答案|정답)\s*[:=]\s*[A-H](?:$|[。.!)\]])/iu;
export const markedOption = /(?:[✓✔✅]|\(\s*(?:correct(?: answer)?|正解|正确答案|정답)\s*\)|\[\s*(?:correct(?: answer)?|正解|正确答案|정답)\s*\])$/iu;

/** Only for new AI outputs and pending AI drafts. Never regrade existing papers. */
export function draftConflict(content: AssessmentContent, evidence: AssessmentProvenance['evidence']): string | null {
  const prompt = visible(content.prompt);
  if (!prompt) return '题干没有可见文字。';
  if (evidence?.quote && !/[\p{L}\p{N}]/u.test(visible(evidence.quote))) return '引用缺少可核对的文字或数字。';
  if (content.type === 'fill') {
    if (content.answers.some(answer => /^[_\s]*$/u.test(visible(answer)))) return '填空答案只有空白或占位符。';
    return null;
  }
  if (keyLabel.test(prompt)) return '题干中标出了答案。';
  const options = content.options.map(visible);
  if (options.some(option => !option)) return '选项没有可见内容。';
  if (new Set(options).size !== options.length) return '选项去除不可见字符后重复。';
  if (options.some(option => keyLabel.test(option) || markedOption.test(option))) return '选项中带有答案标记。';
  return choiceConflict(content);
}
