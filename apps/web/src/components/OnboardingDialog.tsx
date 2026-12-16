import { useState } from 'react';
import { ArrowRight, Check, GraduationCap } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { LearnerLevel, TargetLanguageCode } from '@lexdistill/protocol';
import { sound } from '../utils/audio.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { fetchLanguageProfile } from '../queries/language-profile.js';
import { invalidateAllLearningQueries } from '../queries/query-keys.js';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog.js';
import { Button } from './ui/button.js';
import { STUDY_GOAL_TRACK_GROUPS, LEARNER_LEVELS } from '../config/learner-profile-options.js';

export function shouldShowOnboarding(state: {
  fresh: boolean;
  isFetched: boolean;
  dismissed: boolean;
  onboardingCompleted: boolean;
}): boolean {
  return state.fresh && state.isFetched && !state.dismissed && !state.onboardingCompleted;
}

export function OnboardingDialog() {
  const profile = useUserProfileStore(s => s.profile);
  const isFetched = useUserProfileStore(s => s.profileLoaded);
  const onboardingCompleted = usePreferencesStore(s => s.onboardingCompleted);
  const fresh = !profile.lastActiveDate && !profile.totalQuizzesAnswered &&
    !profile.totalCardsReviewed && !profile.totalStudyMinutes;
  if (!shouldShowOnboarding({ fresh, isFetched, dismissed: false, onboardingCompleted })) return null;

  // 仅在本次启动已取得有效档案后初始化草稿，后台刷新不覆盖选择。
  return <StartingPoint key={profile.userId} language={profile.targetLanguage} level={profile.learnerLevel} />;
}

function StartingPoint({ language, level }: { language: TargetLanguageCode; level: LearnerLevel }) {
  const [track, setTrack] = useState(language);
  const [selectedLevel, setLevel] = useState(level);
  const userId = useUserProfileStore(s => s.profile.userId);
  const updateProfile = useUserProfileStore(s => s.updateProfile);
  const setActiveTab = useStudySessionStore(s => s.setActiveTab);
  const finish = usePreferencesStore(s => s.completeOnboarding);
  const client = useQueryClient();
  const save = useMutation({
    retry: false,
    mutationFn: async (destination: 'TODAY' | 'RADAR') => {
      change.reset();
      const saved = await updateProfile({ targetLanguage: track, learnerLevel: selectedLevel });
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

  const change = useMutation({
    retry: false,
    mutationFn: (lang: TargetLanguageCode) => fetchLanguageProfile(client, userId, lang),
    onSuccess: saved => {
      setTrack(saved.targetLanguage);
      setLevel(saved.learnerLevel);
    },
  });
  const busy = save.isPending || change.isPending;

  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) finish(); }}>
      <DialogContent showCloseButton={!save.isPending} className="gap-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl">
            <GraduationCap className="size-5 text-accent-ink" />
            选择学习起点
          </DialogTitle>
          <DialogDescription className="text-sm">
            先按自己的感受选择，之后可在「设置 → 学习档案」里调整。
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={busy}>
          <legend className="mb-2 text-sm font-semibold">学习语言</legend>
          <div className="grid grid-cols-3 gap-2">
            {STUDY_GOAL_TRACK_GROUPS.map(t => (
              <Button key={t.lang} aria-pressed={track === t.lang}
                variant="outline"
                className="h-11 text-sm aria-pressed:border-action aria-pressed:bg-selection aria-pressed:text-selection-ink" onClick={() => {
                  if (t.lang === track || busy) return;
                  save.reset();
                  change.mutate(t.lang);
                }}>
                {t.label}
                {track === t.lang && <Check aria-hidden className="size-4" />}
              </Button>
            ))}
          </div>
        </fieldset>
        <fieldset disabled={busy}>
          <legend className="mb-2 text-sm font-semibold">当前水平</legend>
          <div className="grid gap-2">
            {LEARNER_LEVELS.map(l => (
              <Button key={l.id} aria-pressed={selectedLevel === l.id}
                variant="outline"
                onClick={() => setLevel(l.id)}
                className="aria-pressed:border-action aria-pressed:bg-selection aria-pressed:text-selection-ink h-auto justify-start whitespace-normal py-3 text-left text-sm">
                <span className="w-14 shrink-0">{l.label}</span>
                <span className="flex-1 font-normal text-ink-soft">{l.sub}</span>
                {selectedLevel === l.id && <Check aria-hidden className="size-4" />}
              </Button>
            ))}
          </div>
        </fieldset>
        {change.isPending && <p role="status" className="text-sm text-ink-ghost">正在读取该语种的学习档案…</p>}
        {change.isError && <p role="alert" className="text-sm text-ink-rose-800-rose-200">所选语种档案读取失败，已保留当前选择。请重新选择语种。</p>}
        {save.isError && <p role="alert" className="text-sm text-ink-rose-800-rose-200">{save.error.message}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" disabled={save.isPending} onClick={finish}>稍后设置</Button>
          {selectedLevel !== 'NOVICE' && (
            <Button variant="outline" disabled={busy} onClick={() => save.mutate('RADAR')}>
              去定级
            </Button>
          )}
          <Button className="ml-auto" disabled={busy} onClick={() => save.mutate('TODAY')}>
            {save.isPending ? '保存中…' : '进入今日学习'}
            <ArrowRight aria-hidden className="size-4" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
