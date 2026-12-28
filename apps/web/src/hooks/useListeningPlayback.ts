import { useEffect, useRef, useState } from 'react';
import { useRecordListening } from '../queries/activity-history.js';
import { toast } from 'sonner';
import { useTts } from './useTts.js';
import { useTtsStore } from '../stores/useTtsStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { normalizeTrackLanguage } from '../learning/learning-shell.js';
import type { SupportedLanguage } from '../utils/audio.js';

export function useListeningPlayback(text: string, language: SupportedLanguage) {
  const tts = useTts();
  const [playing, setPlaying] = useState(false);
  const generation = useRef(0);
  const owned = useRef(false);
  const userId = useUserProfileStore(s => s.profile.userId);
  const record = useRecordListening(userId, normalizeTrackLanguage(language.toLowerCase()));
  const stop = () => {
    generation.current++;
    if (owned.current && useTtsStore.getState().currentText === text) tts.stop();
    owned.current = false;
    setPlaying(false);
  };
  useEffect(() => {
    setPlaying(false);
    return () => {
      generation.current++;
      if (owned.current && useTtsStore.getState().currentText === text) tts.stop();
      owned.current = false;
    };
  }, [text, language, tts.stop]);
  const play = async () => {
    if (!text.trim()) return;
    const token = ++generation.current;
    let startedAt: number | undefined;
    owned.current = true;
    setPlaying(true);
    try {
      await tts.speak(text, {
        lang: language, purpose: 'dictation',
        onStart: () => { if (generation.current === token) startedAt = performance.now(); },
        onEnd: () => {
          if (generation.current !== token) return;
          generation.current++;
          owned.current = false;
          setPlaying(false);
          if (startedAt !== undefined) record.mutate(Math.max(0, performance.now() - startedAt));
        },
        onError: () => {
          if (generation.current !== token) return;
          generation.current++;
          owned.current = false;
          setPlaying(false);
          toast.error('音频播放失败，请检查语音设置后重试。');
        },
      });
    } catch {
      if (generation.current === token) { generation.current++; owned.current = false; setPlaying(false); }
    }
  };
  return { playing, play, stop, rate: tts.rate, setRate: tts.setRate };
}
