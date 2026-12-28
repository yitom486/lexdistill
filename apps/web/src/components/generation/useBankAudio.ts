import { useLayoutEffect, useRef, useState } from 'react';
import { useRecordListening } from '../../queries/activity-history.js';
import { useGenerationAudioMutation, type GenerationAudioScope } from '../../queries/generation.js';

// A paper owns one playback. A superseded read can finish, but cannot acquire a URL or play.
export function useBankAudio(scope: GenerationAudioScope) {
  const { userId, taskId, paperId, language, reviewOnly } = scope;
  const audio = useGenerationAudioMutation(scope);
  const current = useRef<AbortController | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ materialId: string; message: string } | null>(null);
  const record = useRecordListening(userId, language);

  useLayoutEffect(() => () => current.current?.abort(), [userId, taskId, paperId, language, reviewOnly]);

  const stop = () => {
    current.current?.abort();
    current.current = null;
    audio.reset();
    setPlaying(null);
    setFailure(null);
  };

  const play = async (materialId: string) => {
    stop();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    const fail = (message: string) => {
      if (signal.aborted) return;
      stop();
      setFailure({ materialId, message });
    };
    try {
      const blob = await audio.mutateAsync({ materialId, signal });
      if (signal.aborted) return;
      audio.reset();
      const el = new Audio();
      const url = URL.createObjectURL(blob);
      signal.addEventListener('abort', () => {
        el.onended = el.onerror = null;
        el.pause();
        el.removeAttribute('src');
        el.load();
        URL.revokeObjectURL(url);
      }, { once: true });
      const startedAt = performance.now();
      el.onended = () => {
        if (signal.aborted) return;
        stop();
        if (!reviewOnly) record.mutate(Math.max(0, performance.now() - startedAt));
      };
      el.onerror = () => fail('音频播放失败，请重试。');
      el.src = url;
      setPlaying(materialId);
      try {
        await el.play();
      } catch {
        fail('音频播放失败，请重试。');
      }
    } catch (cause) {
      fail(cause instanceof Error ? cause.message : '音频加载失败，请重试。');
    }
  };
  return { play, stop, playing, failure, loading: audio.isPending ? audio.variables.materialId : null };
}

export type BankAudioPlayer = ReturnType<typeof useBankAudio>;
