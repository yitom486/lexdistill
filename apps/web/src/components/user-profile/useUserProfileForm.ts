import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { invalidateAllLearningQueries } from '../../queries/query-keys.js';
import { getLearningShellConfig } from '../../learning/learning-shell.js';
import { sound } from '../../utils/audio.js';
import type { TargetLanguage } from '@lexdistill/learner-core';
import { isExamGoal, type LearnerProfile, type StudyGoal, type LearnerLevel, type JlptLevel } from '@lexdistill/protocol';
import { findTrackGroup } from '../../config/learner-profile-options.js';
import { usesLocalReview } from '../../platform/local-review.js';
import { fetchLanguageProfile } from '../../queries/language-profile.js';

export function useUserProfileForm(onSaved?: () => void) {
  const queryClient = useQueryClient();
  const profile = useUserProfileStore((s) => s.profile);
  const isOpen = useUserProfileStore((s) => s.isProfileModalOpen);
  const setOpen = useUserProfileStore((s) => s.setProfileModalOpen);
  const updateProfile = useUserProfileStore((s) => s.updateProfile);

  const baseline = useRef({ active: profile, track: profile });
  const networkMode = usesLocalReview(profile.userId) ? 'always' : 'online';
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [studyGoal, selectGoal] = useState<StudyGoal>(profile.studyGoal);
  const [goalTrack, setGoalTrack] = useState<TargetLanguage>(profile.targetLanguage);
  const [conversationGoal, setConversationGoal] = useState(false);
  const [score, setScore] = useState('');
  const [examDate, setExamDate] = useState('');
  const [learnerLevel, setLearnerLevel] = useState<LearnerLevel>(profile.learnerLevel);
  const [dailyGoalQuizzes, setDailyGoalQuizzes] = useState(profile.dailyGoalQuizzes);
  const [dailyGoalCards, setDailyGoalCards] = useState(profile.dailyGoalCards);
  const [dailyGoalNewWords, setDailyGoalNewWords] = useState(profile.dailyGoalNewWords);
  const [wordLevels, setWordLevels] = useState<JlptLevel[] | null>(profile.wordLevelFilter);
  const loadTrack = (saved: LearnerProfile) => {
    baseline.current.track = saved;
    setGoalTrack(saved.targetLanguage);
    selectGoal(saved.studyGoal);
    setConversationGoal(saved.conversationGoal ?? saved.studyGoal === 'DAILY_CONVERSATION');
    setScore(saved.examTargetScore?.toString() ?? '');
    setExamDate(saved.examDate ?? '');
    setLearnerLevel(saved.learnerLevel);
    setDailyGoalQuizzes(saved.dailyGoalQuizzes);
    setDailyGoalCards(saved.dailyGoalCards);
    setDailyGoalNewWords(saved.dailyGoalNewWords);
    setWordLevels(saved.wordLevelFilter);
  };

  // Refreshing today's counters must not reset edits to a different language.
  useEffect(() => {
    if (!isOpen) return;
    const saved = useUserProfileStore.getState().profile;
    baseline.current.active = saved;
    setDisplayName(saved.displayName);
    loadTrack(saved);
  }, [isOpen, profile.userId]);

  const trackGoals = findTrackGroup(goalTrack).goals;
  const setStudyGoal = (goal: StudyGoal) => {
    if (goal === studyGoal) return;
    selectGoal(goal);
    if (goal === 'DAILY_CONVERSATION') setConversationGoal(true);
    setScore('');
    setExamDate('');
  };
  const change = useMutation({
    networkMode, retry: false, meta: { reportsErrorInline: true },
    mutationFn: (lang: TargetLanguage) => fetchLanguageProfile(queryClient, profile.userId, lang),
    onSuccess: saved => { if (isOpen) loadTrack(saved); },
  });
  const handleTrackChange = (lang: TargetLanguage) => {
    if (lang === goalTrack || change.isPending || save.isPending) return;
    sound.playClick();
    save.reset();
    change.mutate(lang);
  };

  const save = useMutation({
    networkMode, retry: false, meta: { reportsErrorInline: true },
    mutationFn: async () => {
      if (!trackGoals.some(item => item.id === studyGoal)) throw new Error('请选择当前语种的学习目标。');
      const saved = await updateProfile({
        displayName: displayName.trim() || '学习者', studyGoal, learnerLevel, targetLanguage: goalTrack,
        conversationGoal, examTargetScore: isExamGoal(studyGoal) && score !== '' ? Number(score) : null,
        examDate: isExamGoal(studyGoal) && examDate ? examDate : null,
        dailyGoalQuizzes, dailyGoalCards, dailyGoalNewWords,
        ...(goalTrack === 'ja' ? { wordLevelFilter: wordLevels } : {}),
      }, baseline.current);
      if (!saved) throw new Error('档案未保存，请检查目标分数、考试日期和网关连接。');
    },
    onSuccess: async () => {
      onSaved?.();
      await invalidateAllLearningQueries(queryClient);
      if (!usesLocalReview(profile.userId)) void useUserProfileStore.getState().fetchProfile(profile.userId);
      sound.playSuccess();
      setOpen(false);
      toast.success(`已保存${getLearningShellConfig(goalTrack).trackName}学习目标`);
    },
  });
  const isSaving = save.isPending || change.isPending;
  const handleSave = () => { if (!isSaving) save.mutate(); };

  return {
    isOpen,
    setOpen: (open: boolean) => {
      if (isSaving) return;
      save.reset();
      change.reset();
      setOpen(open);
    },
    error: save.error?.message ?? change.error?.message,
    displayName,
    setDisplayName,
    studyGoal,
    setStudyGoal,
    goalTrack,
    conversationGoal, setConversationGoal, score, setScore, examDate, setExamDate,
    handleTrackChange,
    learnerLevel,
    setLearnerLevel,
    dailyGoalQuizzes,
    setDailyGoalQuizzes,
    dailyGoalCards,
    setDailyGoalCards,
    dailyGoalNewWords,
    setDailyGoalNewWords,
    wordLevels,
    setWordLevels,
    isSaving,
    trackGoals,
    handleSave,
  };
}
