import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { QUERY_KEYS, invalidateAllLearningQueries } from '../../queries/query-keys.js';
import { getLearningShellConfig } from '../../learning/learning-shell.js';
import { sound } from '../../utils/audio.js';
import type { TargetLanguage } from '@lexdistill/learner-core';
import { LearnerProfileSchema, isExamGoal, type LearnerProfile, type StudyGoal, type LearnerLevel, type JlptLevel } from '@lexdistill/protocol';
import { findTrackGroup } from '../../config/learner-profile-options.js';
import { GATEWAY_BASE_URL } from '../../lib/api-client.js';

export function useUserProfileForm() {
  const queryClient = useQueryClient();
  const profile = useUserProfileStore((s) => s.profile);
  const isOpen = useUserProfileStore((s) => s.isProfileModalOpen);
  const setOpen = useUserProfileStore((s) => s.setProfileModalOpen);
  const updateProfile = useUserProfileStore((s) => s.updateProfile);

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

  useEffect(() => {
    if (!isOpen) return;
    setDisplayName(profile.displayName);
    loadTrack(profile);
  }, [isOpen, profile]);

  const trackGoals = findTrackGroup(goalTrack).goals;
  const setStudyGoal = (goal: StudyGoal) => {
    if (goal === studyGoal) return;
    selectGoal(goal);
    if (goal === 'DAILY_CONVERSATION') setConversationGoal(true);
    setScore('');
    setExamDate('');
  };
  const change = useMutation({
    mutationFn: (lang: TargetLanguage) => queryClient.fetchQuery({
      queryKey: [...QUERY_KEYS.PROFILE, profile.userId, lang, 'settings'],
      staleTime: 0,
      queryFn: async () => {
        const res = await fetch(`${GATEWAY_BASE_URL}/api/profile/${encodeURIComponent(profile.userId)}?lang=${lang}`);
        if (!res.ok) throw new Error();
        const saved = LearnerProfileSchema.parse((await res.json()).profile);
        if (saved.userId !== profile.userId || saved.targetLanguage !== lang) throw new Error();
        return saved;
      },
    }),
    onSuccess: saved => { if (isOpen) loadTrack(saved); },
    onError: () => toast.error('该语种档案读取失败，已保留当前设置。'),
  });
  const handleTrackChange = (lang: TargetLanguage) => {
    if (lang === goalTrack || change.isPending || save.isPending) return;
    sound.playClick();
    change.mutate(lang);
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!trackGoals.some(item => item.id === studyGoal)) throw new Error('请选择当前语种的学习目标。');
      const saved = await updateProfile({
        displayName: displayName.trim() || '学习者', studyGoal, learnerLevel, targetLanguage: goalTrack,
        conversationGoal, examTargetScore: isExamGoal(studyGoal) && score !== '' ? Number(score) : null,
        examDate: isExamGoal(studyGoal) && examDate ? examDate : null,
        dailyGoalQuizzes, dailyGoalCards, dailyGoalNewWords, wordLevelFilter: wordLevels,
      });
      if (!saved) throw new Error('档案未保存，请检查目标分数、考试日期和网关连接。');
    },
    onSuccess: async () => {
      await invalidateAllLearningQueries(queryClient);
      void useUserProfileStore.getState().fetchProfile(profile.userId);
      sound.playSuccess();
      setOpen(false);
      toast.success(`已保存${getLearningShellConfig(goalTrack).trackName}学习目标`);
    },
    onError: error => toast.error(error.message),
  });
  const isSaving = save.isPending || change.isPending;
  const handleSave = () => { if (!isSaving) save.mutate(); };

  return {
    isOpen,
    setOpen,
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
