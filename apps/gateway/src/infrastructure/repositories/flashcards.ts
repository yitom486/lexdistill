import { type Result, BusinessError } from '@lexdistill/shared';
import {
  proposeCardDrafts,
  listCardDrafts,
  updateCardDraft,
  acceptCardDraft,
  dismissCardDraft,
} from '../../modules/flashcards/persistence/card-drafts.js';
import {
  listCardFormats,
  saveCardFormat,
  resetCardFormat,
  getAnkiSettings,
  saveAnkiSettings,
  readMediaBytes,
  storeMedia,
} from '@lexdistill/storage-sqlite';
import { previewCard } from '../../modules/flashcards/application/card-preview.js';
import {
  pushCardToAnki,
  type AnkiPushRequest,
  type AnkiPushResult,
} from '../../modules/flashcards/application/anki-push.js';
import { importApkgNotes } from '../../modules/flashcards/application/apkg-import.js';
import { exportApkgFromCards } from '../../modules/flashcards/application/apkg-export.js';
import type { RepoDeps } from '../persistence/repo-context.js';

export function createFlashcardsRepository(deps: RepoDeps) {
  return {
    proposeCardDrafts: proposeCardDrafts.bind(undefined, deps),
    listCardDrafts: listCardDrafts.bind(undefined, deps),
    updateCardDraft: updateCardDraft.bind(undefined, deps),
    acceptCardDraft: acceptCardDraft.bind(undefined, deps),
    dismissCardDraft: dismissCardDraft.bind(undefined, deps),
    listCardFormats: listCardFormats.bind(undefined, deps),
    saveCardFormat: saveCardFormat.bind(undefined, deps),
    resetCardFormat: resetCardFormat.bind(undefined, deps),
    previewCardFormat: previewCard.bind(undefined, deps),
    getAnkiPushSettings: getAnkiSettings.bind(undefined, deps),
    saveAnkiPushSettings: saveAnkiSettings.bind(undefined, deps),
    async pushCardToAnki(request: AnkiPushRequest): Promise<Result<AnkiPushResult, BusinessError>> {
      return pushCardToAnki(deps, fetch, request);
    },
    importApkgNotes: importApkgNotes.bind(undefined, deps),
    exportApkgFile: exportApkgFromCards.bind(undefined, deps),
    readMediaFile: readMediaBytes.bind(undefined, deps),
    storeMediaFile: storeMedia.bind(undefined, deps),
  };
}

export type FlashcardsRepository = ReturnType<typeof createFlashcardsRepository>;
