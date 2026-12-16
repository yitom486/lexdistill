import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudySessionStore } from '../../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { DEFAULT_USER_ID } from '../../queries/query-keys.js';
import { toast } from 'sonner';
import type { ReadingPassageSet } from '@lexdistill/protocol';
import { sound, speechStudio } from '../../utils/audio.js';
import { openLookupPopup } from '../../lib/lookup-popup-bus.js';
import { normalizeSelectionText, type LookupLanguage } from '../../lib/selection-text.js';
import { toPlainReadingText } from '../../utils/plain-text.js';
import { useReadingRound } from './useReadingRound.js';
import { useReadingSetsQuery, useGenerateReadingSetMutation } from '../../queries/reading-news-queries.js';
import { useAddAnnotationMutation } from '../../queries/textbook-annotations.js';
import { useAddCardsMutation } from '../../queries/cards-mistakes-questions.js';

export interface SelectionAnchor {
  text: string;
  x: number;
  y: number;
}

interface ReadingSessionInput {
  origin: 'ai' | 'news';
  readingLanguage: 'JA' | 'EN' | 'KO';
  passageRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * 阅读会话编排：篇目/题目推进、作答计分、朗读、划词工具、生成与成绩回写。
 * 只做交互编排；篇目来源、批改与持久化归 query/mutation。生成与批改无 abort
 * 通道，迟到回执用 epoch 隔离，不覆盖用户已切换的新上下文。
 */
export function useReadingSession({ origin, readingLanguage, passageRef }: ReadingSessionInput) {
  const userId = useUserProfileStore(s => s.profile.userId) || DEFAULT_USER_ID;
  const setsQuery = useReadingSetsQuery(origin, readingLanguage, userId);
  const generateMutation = useGenerateReadingSetMutation(userId);
  const addAnnotationMutation = useAddAnnotationMutation();
  const addCardsMutation = useAddCardsMutation();

  const combinedSets: ReadingPassageSet[] = useMemo(() => setsQuery.data ?? [], [setsQuery.data]);

  const [activeSetId, setActiveSetId] = useState<string>('');
  const mounted = useRef(false);
  const liveSetKey = useRef('');
  const annotationLocked = useRef(false);
  const cardLocked = useRef(false);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [selectionRange, setSelectionRange] = useState<SelectionAnchor | null>(null);
  const liveSelection = useRef<string | undefined>(undefined);
  liveSelection.current = selectionRange?.text;
  // 生成 epoch：用户切来源/语种后，迟到回执只刷新列表，不抢当前篇目
  const generateEpoch = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generateEpoch.current += 1;
      speechStudio.stop();
    };
  }, []);
  useEffect(() => {
    generateEpoch.current += 1;
    speechStudio.stop();
    setIsPlayingAudio(false);
    setSelectionRange(null);
  }, [origin, readingLanguage, userId]);

  // A refetch for the same passage must not advance an in-flight round.
  useEffect(() => {
    if (combinedSets.some(set => set.id === activeSetId)) return;
    setActiveSetId(combinedSets[0]?.id ?? '');
  }, [combinedSets, activeSetId]);

  const activeSet: ReadingPassageSet | undefined =
    combinedSets.find((s) => s.id === activeSetId) ?? combinedSets[0];
  liveSetKey.current = `${userId}:${origin}:${readingLanguage}:${activeSet?.id ?? ''}`;

  const plainBody = useMemo(
    () => (activeSet ? toPlainReadingText(activeSet.body) : ''),
    [activeSet]
  );

  useEffect(() => {
    return () => useStudySessionStore.getState().clearReadingQuote();
  }, [userId, readingLanguage, origin, activeSet?.id]);

  const round = useReadingRound(activeSet, userId, JSON.stringify([userId, origin, readingLanguage, activeSet?.id]));

  // 朗读文章
  const handleTogglePlayAudio = () => {
    if (!activeSet) return;
    sound.playClick();
    if (isPlayingAudio) {
      speechStudio.stop();
      setIsPlayingAudio(false);
    } else {
      setIsPlayingAudio(true);
      speechStudio.speak(plainBody || activeSet.body, {
        lang: activeSet.language,
        onEnd: () => setIsPlayingAudio(false),
        onError: () => setIsPlayingAudio(false),
      });
    }
  };

  const stopAudio = () => {
    speechStudio.stop();
    setIsPlayingAudio(false);
  };

  // 监听划词选择
  const handleMouseUpPassage = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      setSelectionRange(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length <= 1 || !sel.rangeCount) {
      setSelectionRange(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!passageRef.current?.contains(range.startContainer) || !passageRef.current.contains(range.endContainer)) {
      setSelectionRange(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    const parentRect = passageRef.current?.getBoundingClientRect();
    if (parentRect) {
      setSelectionRange({
        text,
        x: Math.max(6, Math.min(parentRect.width - 366, rect.left - parentRect.left + rect.width / 2 - 180)),
        y: Math.max(10, rect.top - parentRect.top - 44),
      });
    }
  };

  const clearSelection = () => {
    setSelectionRange(null);
    window.getSelection()?.removeAllRanges();
  };

  const askAboutSelection = () => {
    if (!activeSet || !selectionRange || activeSet.language !== readingLanguage) return;
    const session = useStudySessionStore.getState();
    useStudySessionStore.setState({ readingQuote: {
      userId, language: readingLanguage, title: activeSet.title, text: selectionRange.text,
    } });
    clearSelection();
    passageRef.current?.focus({ preventScroll: true });
    session.openTutor(null);
  };

  // 划词标记重点：以服务端回执为准，不预告成功
  const handleMarkKeyPoint = () => {
    if (!activeSet || !selectionRange?.text || annotationLocked.current) return;
    annotationLocked.current = true;
    const key = liveSetKey.current;
    sound.playClick();
    const quote = selectionRange.text;
    addAnnotationMutation.mutate(
      {
        documentId: activeSet.id,
        quote,
        kind: 'KEY_POINT',
        startOffset: 0,
        endOffset: quote.length,
      },
      {
        onSuccess: () => {
          if (!mounted.current || key !== liveSetKey.current) return;
          toast.success(`重点批注已保存：“${quote.slice(0, 15)}...”`);
          if (liveSelection.current === quote) clearSelection();
        },
        onError: (e) => { if (mounted.current && key === liveSetKey.current) toast.error(e instanceof Error ? e.message : '批注保存失败，请重试。'); },
        onSettled: () => { annotationLocked.current = false; },
      }
    );
    // 保存失败保留选区，允许原地重试。
  };

  // 划词查词典：经总线复用全局查词浮层
  const handleLookupSelection = () => {
    if (!activeSet || !selectionRange?.text) return;
    const language: LookupLanguage =
      activeSet.language === 'EN' ? 'en' : activeSet.language === 'KO' ? 'ko' : 'ja';
    const text = normalizeSelectionText(selectionRange.text);
    if (!text) return;
    sound.playClick();
    const parentRect = passageRef.current?.getBoundingClientRect();
    const x = parentRect ? parentRect.left + selectionRange.x : window.innerWidth / 2 - 130;
    const y = parentRect ? parentRect.top + selectionRange.y + 44 : 120;
    openLookupPopup({ text, language, x, y });
  };

  // 划词转记忆卡：以服务端回执为准
  const handleConvertToFlashcard = () => {
    if (!activeSet || !selectionRange?.text || cardLocked.current) return;
    cardLocked.current = true;
    const key = liveSetKey.current;
    sound.playClick();
    const quote = selectionRange.text;
    const title = activeSet.title;
    const excerpt = plainBody.slice(0, 80) || activeSet.body.slice(0, 80);
    addCardsMutation.mutate(
      [
        {
          id: `card_${Date.now()}`,
          type: 'VOCAB',
          frontWord: quote,
          reading: '',
          tag: '阅读精读',
          pos: '重点词句',
          backMeaning: `来自阅读篇目《${title}》的重点摘录与研读。`,
          exampleJp: excerpt,
          exampleHighlight: quote,
          exampleZh: '',
          stability: 1.0,
          reps: 0,
        },
      ],
      {
        onSuccess: () => {
          if (!mounted.current || key !== liveSetKey.current) return;
          toast.success('记忆卡已保存，可在复习页面查看。');
          if (liveSelection.current === quote) clearSelection();
        },
        onError: (e) => { if (mounted.current && key === liveSetKey.current) toast.error(e instanceof Error ? e.message : '转闪卡失败，请重试。'); },
        onSettled: () => { cardLocked.current = false; },
      }
    );
    // 保存失败保留选区，允许原地重试。
  };

  const switchToSet = (id: string) => {
    generateEpoch.current += 1;
    sound.playClick();
    stopAudio();
    setActiveSetId(id);
    clearSelection();
  };

  /** 采用新生成的篇目（调用方负责 epoch 隔离）。 */
  const applyGeneratedSet = (id: string) => {
    stopAudio();
    clearSelection();
    setActiveSetId(id);
  };

  return {
    userId,
    setsQuery,
    combinedSets,
    activeSet,
    plainBody,
    ...round,
    isPlayingAudio,
    selectionRange,
    annotationPending: addAnnotationMutation.isPending,
    cardPending: addCardsMutation.isPending,
    generateMutation,
    generateEpoch,
    isMounted: () => mounted.current,
    handleTogglePlayAudio,
    stopAudio,
    handleMouseUpPassage,
    askAboutSelection,
    handleMarkKeyPoint,
    handleLookupSelection,
    handleConvertToFlashcard,
    switchToSet,
    applyGeneratedSet,
  };
}

export type ReadingSession = ReturnType<typeof useReadingSession>;
