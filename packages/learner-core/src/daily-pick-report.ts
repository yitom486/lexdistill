import { DesktopDailyPickReportSchema, type DailyPickRequest } from '@lexdistill/protocol';
import { unitsForTrack } from './course-units.js';
import { JLPT_ORDER } from './vocab-gate.js';

// Both desktop transports must verify the same bank, unit and unlock evidence.
export function desktopDailyPickSchema(userId: string, params: DailyPickRequest) {
  return DesktopDailyPickReportSchema.refine(({ userId: owner, request, words, pick, locked }) => {
    if (owner !== userId) return false;
    const rule = params.courseUnitId
      ? unitsForTrack(params.lang).find((unit) => unit.id === params.courseUnitId)?.evidence
      : undefined;
    if (params.courseUnitId && rule?.type !== 'words-studied') return false;
    const course = rule?.type === 'words-studied' ? rule : undefined;
    const bankId = course?.group ?? params.bankId;
    const japanese = params.lang === 'ja';
    const bankLevel = japanese
      ? JLPT_ORDER.find((level) => bankId.includes('-' + level.toLowerCase() + '-'))
      : undefined;
    const prefix = bankLevel ? bankLevel.toLowerCase() + '_ja_' : 'starter_' + params.lang + '_';
    if (
      request.lang !== params.lang ||
      request.count !== params.count ||
      request.order !== params.order ||
      request.bankId !== params.bankId ||
      request.courseUnitId !== params.courseUnitId ||
      pick.bankId !== bankId ||
      pick.requested !== params.count ||
      pick.returned !== words.length ||
      words.length > params.count ||
      pick.skippedLocked < 0 ||
      japanese !== (pick.unlockedJlptMax !== null) ||
      new Set(words.map((w) => w.entryId)).size !== words.length ||
      words.some(
        (w) =>
          !w.headword.trim() ||
          (w.studied && !w.collected) ||
          (!japanese && w.jlpt) ||
          (course?.entryIds ? !course.entryIds.includes(w.entryId) : !w.entryId.startsWith(prefix))
      )
    ) {
      return false;
    }
    if (locked) {
      if (
        words.length ||
        locked.requiredJlpt !== bankLevel ||
        [locked.currentMastery, locked.requiredMastery].some((n) => n < 0 || n > 1)
      )
        return false;
    }
    return true;
  }).transform(({ words, pick, locked }) => ({ words, pick, locked }));
}
