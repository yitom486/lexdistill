import {
  installDictionaryPackage,
  listDictionaryPackages,
} from '../../modules/dictionary/application/dictionary-packages.js';
import { installYomitanFromBytes } from '../../modules/dictionary/application/yomitan.js';
import { type Result, BusinessError } from '@lexdistill/shared';
import {
  searchLocalDictionary,
  collectDictionaryEntry,
  sampleLocalDictionaryEntries,
  recordDictionarySearch,
  getDictionarySearchHistory,
  updateDictionarySourceConfig,
} from '../../modules/dictionary/persistence/dictionary.js';
import {
  recordTermExposure,
  listEncounteredTerms,
  backfillEncounteredTermsFromHistory,
  recordReadingExposures,
  listWordlists,
} from '@lexdistill/storage-sqlite';
import type { AgentAdapter } from '@lexdistill/agent-runtime';
import { getTermExamples, type TermExampleItem } from '../../modules/dictionary/application/term-examples.js';
import type { RepoDeps } from '../persistence/repo-context.js';

export function createDictionaryRepository(deps: RepoDeps) {
  return {
    installDictionaryPackage: installDictionaryPackage.bind(undefined, deps.sqlite),
    listDictionaryPackages: listDictionaryPackages.bind(undefined, deps.sqlite),
    installYomitanFromBytes: installYomitanFromBytes.bind(undefined, deps.sqlite),
    searchLocalDictionary: searchLocalDictionary.bind(undefined, deps),
    collectDictionaryEntry: collectDictionaryEntry.bind(undefined, deps),
    recordDictionarySearch: recordDictionarySearch.bind(undefined, deps),
    getDictionarySearchHistory: getDictionarySearchHistory.bind(undefined, deps),
    recordTermExposure: recordTermExposure.bind(undefined, deps),
    listEncounteredTerms: listEncounteredTerms.bind(undefined, deps),
    backfillEncounteredTermsFromHistory: backfillEncounteredTermsFromHistory.bind(undefined, deps),
    recordReadingExposures: recordReadingExposures.bind(undefined, deps),
    async getTermExamples(
      input: { language: string; headword: string; reading?: string; meanings: string[] },
      adapter?: AgentAdapter | undefined
    ): Promise<Result<TermExampleItem[], BusinessError>> {
      return getTermExamples(deps, adapter, {
        language: input.language,
        headword: input.headword,
        ...(input.reading !== undefined ? { reading: input.reading } : {}),
        meanings: input.meanings,
      });
    },
    listWordlists: listWordlists.bind(undefined, deps),
    updateDictionarySourceConfig: updateDictionarySourceConfig.bind(undefined, deps),
    sampleLocalDictionaryEntries: sampleLocalDictionaryEntries.bind(undefined, deps),
  };
}

export type DictionaryRepository = ReturnType<typeof createDictionaryRepository>;
