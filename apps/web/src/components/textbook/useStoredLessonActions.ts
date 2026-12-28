import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { normalizeTrackLanguage } from '../../learning/learning-shell.js';
import { sound } from '../../utils/audio.js';
import { useTextbookLessonQuizMutation } from '../../queries/textbook-library.js';
import { usePrependQuestionMutation } from '../../queries/cards-mistakes-questions.js';
import { useCollectVocabularyMutation } from '../../queries/vocabulary.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { useStudySessionStore } from '../../stores/useStudySessionStore.js';
import { lessonQuiz as prepareLessonQuiz } from '../../lib/quiz-question.js';
import type {
  FuriganaWord,
  TextbookBook,
  TextbookLesson,
  TextbookVocabulary,
} from '../../models/textbook.js';
import type { VocabularyEntry } from '@lexdistill/protocol';

interface LessonActionsInput {
  currentBook: TextbookBook | undefined;
  currentLesson: TextbookLesson | undefined;
  vocabularyEntries: VocabularyEntry[];
  onStartLessonQuiz: (lessonId: string, lessonTitle: string) => void;
}

/**
 * 课次动作编排：本课出题、教材词加卡。
 * 只做交互编排；出题与收集持久化归 mutation。生成与提交用同步
 * ref 锁防同 tick 重复；失败保留上下文可重试。
 */
export function useStoredLessonActions(input: LessonActionsInput) {
  const { currentBook, currentLesson, vocabularyEntries, onStartLessonQuiz } = input;
  const userId = useUserProfileStore(s => s.profile.userId);
  const language = useUserProfileStore(s => s.profile.targetLanguage);
  const lessonQuiz = useTextbookLessonQuizMutation(userId);
  const prependQuestion = usePrependQuestionMutation(userId, currentBook?.language);
  const collectVocabulary = useCollectVocabularyMutation(currentBook?.language?.toLowerCase());
  const presentQuiz = useStudySessionStore((s) => s.presentQuiz);
  const [quizzing, setQuizzing] = useState(false);
  // 同步出题/收藏锁：与 disabled 双重保护同 tick 连击
  const quizzingRef = useRef(false);
  const collectingRef = useRef(false);
  const mounted = useRef(false);
  const liveKey = useRef('');
  liveKey.current = `${userId}:${language}:${currentBook?.id}:${currentLesson?.id}`;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // 本课真出题（按课批量保存后进入 QUIZ；无 documentId 时走旧跳转回退）。
  const startRealLessonQuiz = async (
    documentId: string | undefined,
    lessonId: string,
    lessonTitle: string
  ) => {
    if (!documentId) {
      onStartLessonQuiz(lessonId, lessonTitle);
      return;
    }
    if (quizzingRef.current || lessonQuiz.isPending) return;
    quizzingRef.current = true;
    const requestKey = liveKey.current;
    sound.playClick();
    setQuizzing(true);
    try {
      const track = normalizeTrackLanguage(currentBook?.language?.toLowerCase() ?? language);
      const r = await lessonQuiz.mutateAsync({ documentId, lessonId, language: track, count: 5 });
      if (!mounted.current || requestKey !== liveKey.current) return;
      if (r.questions.length === 0) {
        toast.error('本课暂无可用语料出题');
        return;
      }
      const category = `教材专属 · 《${r.bookTitle}》${r.lessonTitle}`;
      let questions = r.localQuestions;
      if (!questions) {
        const prepared = prepareLessonQuiz(r.questions, category);
        await prependQuestion.mutateAsync(prepared.items);
        questions = prepared.questions;
      } else if (!questions.length) {
        toast.info('翻译题已收进练习队列，本课没有可直接判分的客观题。');
        return;
      }
      if (!mounted.current || requestKey !== liveKey.current) return;
      presentQuiz({ surface: 'quiz', collectionId: r.collectionId, questions, stepIndex: 0 });
      sound.playSuccess();
      toast.success(`已打开 ${questions.length} 道客观题（本课共 ${r.questions.length} 道题已收进练习队列）`);
    } catch (e) {
      if (!mounted.current || requestKey !== liveKey.current) return;
      sound.playMistake();
      toast.error(e instanceof Error ? e.message : '本课出题失败');
    } finally {
      if (mounted.current) setQuizzing(false);
      quizzingRef.current = false;
    }
  };

  const handleAddCard = (word: FuriganaWord | TextbookVocabulary) => {
    if (!currentBook || !currentLesson || collectingRef.current) return;
    const isVocab = 'kanji' in word;
    const candidates = vocabularyEntries.filter(entry => entry.word === (isVocab ? word.kanji : word.surface)
      && entry.reading === (isVocab ? word.kana : word.reading ?? '')
      && entry.sources.some(source => source.documentId === currentBook.documentId && source.chapterId === currentLesson.id));
    if (candidates.length !== 1 || !currentBook.documentId) { toast.error('未找到对应的教材词条，请重新加载教材'); return; }
    collectingRef.current = true;
    collectVocabulary.mutate({ vocabularyId: candidates[0]!.id, documentId: currentBook.documentId, chapterId: currentLesson.id }, {
      onSuccess: result => toast.success(result.created ? '已加入复习' : '已在复习中，进度已保留'),
      onError: error => toast.error(error.message),
      onSettled: () => { collectingRef.current = false; },
    });
  };

  const addedCardsMap: Record<string, boolean> = Object.fromEntries(
    (currentLesson?.vocabularies ?? []).map(word => [word.id,
      vocabularyEntries.some(entry => entry.word === word.kanji && entry.reading === word.kana && entry.collected
        && entry.sources.some(source => source.documentId === currentBook?.documentId && source.chapterId === currentLesson?.id))])
  );

  return {
    quizzing,
    startRealLessonQuiz,
    handleAddCard,
    addedCardsMap,
    collecting: collectVocabulary.isPending,
  };
}

export type StoredLessonActions = ReturnType<typeof useStoredLessonActions>;
