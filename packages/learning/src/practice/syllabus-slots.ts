import { MaxGenerationBatch, type AssessmentSyllabus, type SyllabusCoverage } from '@lexdistill/protocol';

type Slot = Pick<AssessmentSyllabus['rows'][number], 'type' | 'skillId' | 'level'>;

/** A missing level on the requirement allows any difficulty, including an unlabelled item. */
export function matchesSyllabusSlot(required: Slot, candidate: Slot) {
  return required.type === candidate.type && required.skillId === candidate.skillId &&
    (required.level === null || required.level === candidate.level);
}

/** The displayed consent list and the actual model request must agree, including order. */
export function generationSlots(coverage: SyllabusCoverage): Slot[] {
  return coverage.rows.flatMap(({ type, skillId, level, missing }) =>
    Array.from({ length: missing }, () => ({ type, skillId, level })),
  ).slice(0, MaxGenerationBatch);
}
