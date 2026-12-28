// Build-only input for Tauri. Do not serialize SDK objects, keys or user preferences.
import { writeFileSync } from 'node:fs';
import { listProviders } from 'gemini-tts-studio/server';
import { TTS_PREVIEW_TEXTS } from '@lexdistill/speech';

const destination = process.argv[2];
if (!destination) throw new Error('Expected the TTS catalog output path');
const providers = listProviders().map(({ id, displayName }) => ({ id, displayName }));
const { en, ja, ko } = TTS_PREVIEW_TEXTS;
writeFileSync(destination, JSON.stringify({ providers, previewTexts: { en, ja, ko } }));
