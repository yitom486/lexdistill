import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { LearnerProfile, TargetLanguageCode } from '@lexdistill/protocol';
import { sound } from '../../utils/audio.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { useStudySessionStore } from '../../stores/useStudySessionStore.js';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';
import { usesLocalReview } from '../../platform/local-review.js';
import { fetchLanguageProfile } from '../../queries/language-profile.js';
import { invalidateAllLearningQueries } from '../../queries/query-keys.js';

function draftFor(profile: LearnerProfile) {
  return {
    learnerLevel: profile.learnerLevel,
    studyGoal: profile.studyGoal,
    conversationGoal: profile.studyGoal !== 'DAILY_CONVERSATION' && !!profile.conversationGoal,
    savedGoal: profile.studyGoal,
    original: profile,
    hasExamDetails: profile.examDate != null || profile.examTargetScore != null,
  };
}

type Draft = ReturnType<typeof draftFor>;

export function useStartingPoint(profile: LearnerProfile) {
  const [active] = useState(profile);
  const networkMode = usesLocalReview(profile.userId) ? 'always' : 'online';
  const [track, setTrack] = useState(profile.targetLanguage);
  const [drafts, setDrafts] = useState<Partial<Record<TargetLanguageCode, Draft>>>(
    () => ({ [profile.targetLanguage]: draftFor(profile) }),
  );
  const draft = drafts[track]!;
  const edit = (fields: Partial<Pick<Draft, 'studyGoal' | 'conversationGoal' | 'learnerLevel'>>) => {
    save.reset();
    setDrafts(current => ({ ...current, [track]: { ...current[track]!, ...fields } }));
  };
  const updateProfile = useUserProfileStore(s => s.updateProfile);
  const setActiveTab = useStudySessionStore(s => s.setActiveTab);
  const finish = usePreferencesStore(s => s.completeOnboarding);
  const client = useQueryClient();
  const change = useMutation({
    networkMode, retry: false,
    mutationFn: (lang: TargetLanguageCode) => fetchLanguageProfile(client, profile.userId, lang),
    onSuccess: saved => {
      setDrafts(current => ({ ...current, [saved.targetLanguage]: draftFor(saved) }));
      setTrack(saved.targetLanguage);
    },
  });
  const save = useMutation({
    networkMode, retry: false,
    mutationFn: async (destination: 'TODAY' | 'RADAR') => {
      change.reset();
      const { learnerLevel, studyGoal, conversationGoal } = draft;
      const saved = await updateProfile({
        targetLanguage: track, learnerLevel, studyGoal,
        conversationGoal: studyGoal === 'DAILY_CONVERSATION' || conversationGoal,
      }, { active, track: draft.original });
      if (!saved) throw new Error('学习档案保存失败，请检查学习服务连接后重试。');
      return destination;
    },
    onSuccess: async destination => {
      await invalidateAllLearningQueries(client);
      finish();
      setActiveTab(destination);
      sound.playCorrect();
    },
  });
  const busy = save.isPending || change.isPending;
  const selectTrack = (language: TargetLanguageCode) => {
    if (language === track || busy) return;
    save.reset();
    change.reset();
    if (drafts[language]) setTrack(language);
    else change.mutate(language);
  };
  return { track, draft, edit, selectTrack, save, change, finish, busy };
}
