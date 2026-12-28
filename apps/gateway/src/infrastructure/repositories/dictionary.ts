import {
  installDictionaryPackage,
  listDictionaryPackages,
} from '../../modules/dictionary/application/dictionary-packages.js';
import { installYomitanFromBytes } from '../../modules/dictionary/application/yomitan.js';
import { ok, type Result, BusinessError } from '@lexdistill/shared';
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

import { desktopOwner } from '../desktop-owner.js';
import type { NativeDictionary } from '../desktop-dictionary.js';
import type { LexiconRepository } from '../../modules/dictionary/ports.js';

export function createDictionaryRepository(deps: RepoDeps, native: () => NativeDictionary | undefined) {
  const local = {
    searchLocalDictionary: searchLocalDictionary.bind(undefined, deps),
    recordReadingExposures: recordReadingExposures.bind(undefined, deps),
    getDictionarySearchHistory: getDictionarySearchHistory.bind(undefined, deps),
    listEncounteredTerms: listEncounteredTerms.bind(undefined, deps),
    backfillEncounteredTermsFromHistory: backfillEncounteredTermsFromHistory.bind(undefined, deps),
    listWordlists: listWordlists.bind(undefined, deps),
    updateDictionarySourceConfig: updateDictionarySourceConfig.bind(undefined, deps),
    sampleLocalDictionaryEntries: sampleLocalDictionaryEntries.bind(undefined, deps),
  };
  const forUser = (id: string) => (id === desktopOwner ? native() : undefined) ?? local;
  const queries: Pick<LexiconRepository, keyof typeof local> = {
    recordReadingExposures: (input) => forUser(input.userId).recordReadingExposures(input),
    searchLocalDictionary: (...args) => (native() ?? local).searchLocalDictionary(...args),
    sampleLocalDictionaryEntries: (...args) => (native() ?? local).sampleLocalDictionaryEntries(...args),
    updateDictionarySourceConfig: (...args) => (native() ?? local).updateDictionarySourceConfig(...args),
    getDictionarySearchHistory: (id, ...args) => forUser(id).getDictionarySearchHistory(id, ...args),
    listEncounteredTerms: (id, ...args) => forUser(id).listEncounteredTerms(id, ...args),
    backfillEncounteredTermsFromHistory: (id, lang) =>
      forUser(id).backfillEncounteredTermsFromHistory(id, lang),
    listWordlists: (id, lang) => forUser(id).listWordlists(id, lang),
  };
  return {
    ...queries,
    dictionaryBridge: (id: string) => (id === desktopOwner ? native() : undefined),
    async dictionaryPackages() {
      const bridge = native();
      return bridge ? bridge.dictionaryPackages() : ok(listDictionaryPackages(deps.sqlite));
    },
    installDictionaryPackage: installDictionaryPackage.bind(undefined, deps.sqlite),
    listDictionaryPackages: listDictionaryPackages.bind(undefined, deps.sqlite),
    installYomitanFromBytes: installYomitanFromBytes.bind(undefined, deps.sqlite),
    collectDictionaryEntry: collectDictionaryEntry.bind(undefined, deps),
    recordDictionarySearch: recordDictionarySearch.bind(undefined, deps),
    recordTermExposure: recordTermExposure.bind(undefined, deps),
    async getTermExamples(
      input: { language: string; headword: string; reading?: string; meanings: string[] },
      adapter?: AgentAdapter | undefined,
      signal?: AbortSignal
    ): Promise<Result<TermExampleItem[], BusinessError>> {
      return getTermExamples(
        deps,
        adapter,
        {
          language: input.language,
          headword: input.headword,
          ...(input.reading !== undefined ? { reading: input.reading } : {}),
          meanings: input.meanings,
        },
        native(),
        signal
      );
    },
  };
}

export type DictionaryRepository = ReturnType<typeof createDictionaryRepository>;
