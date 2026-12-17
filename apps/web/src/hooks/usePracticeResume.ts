import { useMemo } from 'react';
import { BookOpen, PenLine } from 'lucide-react';
import { useLearningShell } from './useLearningShell.js';
import { useReadingSetsQuery } from '../queries/reading-news-queries.js';
import { createReadingPosition, createReadingRound, hasReadingDraft, readingScope } from '../stores/reading-session.js';
import { createWritingSession, writingDraft, writingScope } from '../stores/writing-session.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';

export function usePracticeResume(userId: string) {
  const { track, defaultReadingLang: language } = useLearningShell();
  const saved = useMemo(() => {
    const position = createReadingPosition(userId, language).getState();
    const { origin } = position;
    const id = position[origin];
    const scope = readingScope(userId, origin, language, id ?? undefined);
    return { id, origin, scope, enabled: !!id && hasReadingDraft(scope) };
  }, [userId, language]);
  const query = useReadingSetsQuery(saved.origin, language, userId, saved.enabled);
  const passage = saved.enabled && query.isSuccess && query.data.find(set =>
    set.id === saved.id && set.language === language && set.origin === saved.origin);
  const reading = useMemo(() => {
    if (!passage) return [];
    const round = createReadingRound(saved.scope, passage).getState();
    if (!round.selected && !round.answers.length) return [];
    return [{
      title: passage.title,
      detail: (round.awaiting ? '成绩待核对' : '继续阅读') + ' · 第 ' + (round.stepIndex + 1) + ' / ' + passage.questions.length + ' 题',
      icon: BookOpen,
      open: () => useStudySessionStore.getState().setActiveTab('READING'),
    }];
  }, [saved, passage]);
  const writing = useMemo(() => (['studio', 'quiz'] as const).flatMap(entry => {
    const scope = writingScope(userId, track, entry);
    const draft = writingDraft(createWritingSession(scope).getState());
    if (!draft) return [];
    return [{
      title: entry === 'studio' ? '写作工作室' : '做题 · 写作',
      detail: (draft.unconfirmed ? '批改待核对' : '本机草稿') + ' · 第 ' + (draft.index + 1) + ' / ' + draft.total + ' 题',
      icon: PenLine,
      open: () => useStudySessionStore.setState({
        activeTab: entry === 'studio' ? 'WRITING' : 'QUIZ', planIntent: null, writingResume: scope,
      }),
    }];
  }), [userId, track]);

  return [...reading, ...writing];
}
