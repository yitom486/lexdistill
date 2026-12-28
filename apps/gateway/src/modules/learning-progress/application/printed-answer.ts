import type { ChapterManifest } from '@lexdistill/document-model';
import type { ExerciseSnapshot } from '@lexdistill/protocol';
import { PrintedGroupSchema, printedHeadings, printedLabel, printedLayout } from '@lexdistill/document-model';
import { BusinessError } from '@lexdistill/shared';

const fail = (message: string): never => {
  throw new BusinessError('E_PRINTED_MATCH', message, 'VALIDATION');
};

/** Prefer an exact section, then its series, then generic keys. Never infer a lesson's page. */
function answerStartPage(chapters: ChapterManifest, target: { lesson: string; group: string | null }) {
  const pages = new Map<number, Set<number>>();
  const group = printedLabel(target.group ?? '');
  const series = group.replace(/-\d+$/, '');
  for (const chapter of chapters) {
    for (const entry of [chapter, ...(chapter.tocEntries ?? [])]) {
      if (!entry.startPage) continue;
      const title = printedLabel(entry.title);
      if (!/参考答案|解答|ANSWERKEY|정답/.test(title) || /用[纸紙]|答题[纸卡]|ANSWERSHEET/.test(title))
        continue;
      const headings = printedHeadings(entry.title);
      if (headings.lesson && printedLabel(headings.lesson) !== target.lesson) continue;
      const label = headings.group && printedLabel(headings.group);
      if (label && label !== group && label !== series) continue;
      const rank = (headings.lesson ? 3 : 0) + (label === group ? 2 : label ? 1 : 0);
      const candidates = pages.get(rank) ?? new Set<number>();
      candidates.add(entry.startPage);
      pages.set(rank, candidates);
    }
  }
  const best = pages.get(Math.max(...pages.keys()));
  return best?.size === 1 ? [...best][0]! : null;
}

export function identifyExercise(
  context: { chapterTitle: string; chapters: ChapterManifest } & (
    Pick<ExerciseSnapshot, 'exercise'> | { prompt: string; answerCount: number }
  )
) {
  const { chapterTitle, chapters } = context;
  const target = printedLayout(
    chapterTitle,
    'exercise' in context ? context.exercise.prompt : context.prompt
  );
  const count =
    'answerCount' in context
      ? context.answerCount
      : Array.isArray(context.exercise.answer)
        ? context.exercise.answer.length
        : 1;
  if (!target || target.count !== count) {
    return fail('无法唯一定位课号、题组或连续小题号。请先复核题干，暂不计分。');
  }
  return { ...target, hintPage: answerStartPage(chapters, target) };
}

export function resolveHeading(target: ReturnType<typeof identifyExercise>, hint?: string) {
  if (target.group && hint) return fail('不能手动替换已有题组。');
  const label = target.group ?? hint?.trim();
  if (!label) return fail('原题未保留题组标题，请对照教材填写。');
  return label;
}

export function checkGroup(target: ReturnType<typeof identifyExercise>, candidate: unknown, hint?: string) {
  const expected = resolveHeading(target, hint);
  const parsed = PrintedGroupSchema.safeParse(candidate);
  if (!parsed.success) return fail('未读到完整答案。请检查答案页是否清晰、是否包含整组小题。');
  const { lesson, group, slots } = parsed.data;
  if (
    printedLabel(lesson) !== target.lesson ||
    printedLabel(group) !== printedLabel(expected) ||
    slots.length !== target.count ||
    slots.some((s, i) => s.number !== target.first + i)
  ) {
    return fail('课号、题组或小题序号与原题不一致，未保存。请重新选择答案页。');
  }
  return parsed.data;
}
