import type { Flashcard } from '@lexdistill/protocol';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { LocalApkg } from './LocalApkg.js';
import { SettingsAnkiSection } from '../settings/SettingsAnkiSection.js';

export default function LocalAnki({ language, currentCard }: { language: TrackLanguage; currentCard: Flashcard | undefined }) {
  return (
    <>
      <SettingsAnkiSection isConnected={false} active currentCard={currentCard} />
      <LocalApkg language={language} />
    </>
  );
}
