import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { invalidateAllLearningQueries } from '../../queries/query-keys.js';
import { getLearningShellConfig } from '../../learning/learning-shell.js';
import { sound } from '../../utils/audio.js';
import type { StudyGoal, LearnerLevel, JlptLevel } from '@lexdistill/protocol';
import type { TargetLanguage } from '@lexdistill/learner-core';
import {
  findStudyGoalOption,
  findTrackGroup,
  defaultGoalForTrack,
} from '../../config/learner-profile-options.js';

export function useUserProfileForm() {
  const queryClient = useQueryClient();
  const profile = useUserProfileStore((s) => s.profile);
  const isOpen = useUserProfileStore((s) => s.isProfileModalOpen);
  const setOpen = useUserProfileStore((s) => s.setProfileModalOpen);
  const updateProfile = useUserProfileStore((s) => s.updateProfile);

  const [displayName, setDisplayName] = useState(profile.displayName);
  const [studyGoal, setStudyGoal] = useState<StudyGoal>(profile.studyGoal);
  const [goalTrack, setGoalTrack] = useState<TargetLanguage>(
    () => findStudyGoalOption(profile.studyGoal)?.lang ?? 'en'
  );
  const [learnerLevel, setLearnerLevel] = useState<LearnerLevel>(profile.learnerLevel);
  const [dailyGoalQuizzes, setDailyGoalQuizzes] = useState(profile.dailyGoalQuizzes);
  const [dailyGoalCards, setDailyGoalCards] = useState(profile.dailyGoalCards);
  const [dailyGoalNewWords, setDailyGoalNewWords] = useState(profile.dailyGoalNewWords);
  const [wordLevels, setWordLevels] = useState<JlptLevel[] | null>(profile.wordLevelFilter);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setDisplayName(profile.displayName);
      setStudyGoal(profile.studyGoal);
      setGoalTrack(findStudyGoalOption(profile.studyGoal)?.lang ?? profile.targetLanguage ?? 'en');
      setLearnerLevel(profile.learnerLevel);
      setDailyGoalQuizzes(profile.dailyGoalQuizzes);
      setDailyGoalCards(profile.dailyGoalCards);
      setDailyGoalNewWords(profile.dailyGoalNewWords);
      setWordLevels(profile.wordLevelFilter);
    }
  }, [isOpen, profile]);

  const trackGoals = findTrackGroup(goalTrack).goals;

  const handleTrackChange = (lang: TargetLanguage) => {
    sound.playClick();
    setGoalTrack(lang);
    const stillValid = findStudyGoalOption(studyGoal)?.lang === lang;
    if (!stillValid) {
      setStudyGoal(defaultGoalForTrack(lang));
    }
  };

  const handleSave = async () => {
    sound.playClick();
    setIsSaving(true);
    const selectedMeta = findStudyGoalOption(studyGoal);
    const targetLanguage = selectedMeta?.lang ?? profile.targetLanguage;

    await updateProfile({
      displayName: displayName.trim() || '学习者',
      studyGoal,
      learnerLevel,
      targetLanguage,
      dailyGoalQuizzes,
      dailyGoalCards,
      dailyGoalNewWords,
      wordLevelFilter: wordLevels,
    });

    // 强隔离闭环：失效全量学习域缓存，确保新轨道干净无污染
    await invalidateAllLearningQueries(queryClient);

    setIsSaving(false);
    sound.playSuccess();
    setOpen(false);

    const targetShell = getLearningShellConfig(targetLanguage);
    toast.success(`学情配置已保存，已切换至【${targetShell.trackName}】学习轨道`);
  };

  return {
    isOpen,
    setOpen,
    displayName,
    setDisplayName,
    studyGoal,
    setStudyGoal,
    goalTrack,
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
