import {
  savePracticePlanTemplate,
  listPracticePlanTemplates,
  getPracticePlanTemplate,
  deletePracticePlanTemplate,
  setPracticePlanTemplateEnabled,
  copyPracticePlanTemplate,
  startPracticePlanRun,
  getPracticePlanRun,
  listPracticePlanRuns,
  savePracticeItemDraft,
  submitPracticeItem,
  listPracticeItemAttempts,
  getPracticeRunItems,
} from '@lexdistill/storage-sqlite';
import { finalizePracticePlanRun } from '../../modules/practice/persistence/practice-plan.js';
import type { RepoDeps } from '../persistence/repo-context.js';

export function createPlansRepository(deps: RepoDeps) {
  return {
    savePracticePlanTemplate: savePracticePlanTemplate.bind(undefined, deps),
    listPracticePlanTemplates: listPracticePlanTemplates.bind(undefined, deps),
    getPracticePlanTemplate: getPracticePlanTemplate.bind(undefined, deps),
    deletePracticePlanTemplate: deletePracticePlanTemplate.bind(undefined, deps),
    setPracticePlanTemplateEnabled: setPracticePlanTemplateEnabled.bind(undefined, deps),
    copyPracticePlanTemplate: copyPracticePlanTemplate.bind(undefined, deps),
    startPracticePlanRun: startPracticePlanRun.bind(undefined, deps),
    getPracticePlanRun: getPracticePlanRun.bind(undefined, deps),
    listPracticePlanRuns: listPracticePlanRuns.bind(undefined, deps),
    savePracticeItemDraft: savePracticeItemDraft.bind(undefined, deps),
    submitPracticeItem: submitPracticeItem.bind(undefined, deps),
    listPracticeItemAttempts: listPracticeItemAttempts.bind(undefined, deps),
    getPracticeRunItems: getPracticeRunItems.bind(undefined, deps),
    finalizePracticePlanRun: finalizePracticePlanRun.bind(undefined, deps),
  };
}
