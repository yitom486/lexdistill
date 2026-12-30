/** Web playback engine and speech request types. */
export {
  voiceNameHints,
  scoreVoiceName,
  pickBestVoiceName,
} from './voice-match.js';
export type {
  TtsGender,
  TtsPurpose,
  TtsTrackLanguage,
  TtsNeuralOptions,
  TtsSpeakHandle,
  TtsSpeakInput,
  TtsSpeakRequest,
  TtsVoiceDescriptor,
  TtsVoicePreference,
} from './types.js';
export {
  TTS_STYLE_PROMPTS,
  bcp47ForTrack,
  normalizeTtsTrackLanguage,
  resolveTtsSpeakRequest,
} from './request.js';
export {
  __resetTtsEnginesForTest,
  getActiveTtsEngine,
  listTtsEngines,
  registerTtsEngine,
  setActiveTtsEngine,
} from './engine.js';
export type { TtsEngine } from './engine.js';
export { TTS_PREVIEW_TEXTS, previewTextForTrack } from './preview-texts.js';
export { StubTtsEngine } from './stub.js';
