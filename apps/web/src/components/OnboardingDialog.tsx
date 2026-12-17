import { ArrowRight, Check, GraduationCap } from 'lucide-react';
import type { LearnerProfile } from '@lexdistill/protocol';
import { useStartingPoint } from './user-profile/useStartingPoint.js';
import { Switch } from './ui/switch.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog.js';
import { Button } from './ui/button.js';
import { findTrackGroup, STUDY_GOAL_TRACK_GROUPS, LEARNER_LEVELS } from '../config/learner-profile-options.js';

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
  return <StartingPoint key={profile.userId} profile={profile} />;
}

function StartingPoint({ profile }: { profile: LearnerProfile }) {
  const { track, draft, edit, selectTrack, save, change, busy, finish } = useStartingPoint(profile);
  const { learnerLevel: selectedLevel, studyGoal } = draft;
  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) finish(); }}>
      <DialogContent showCloseButton={!save.isPending} className="max-w-xl gap-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl">
            <GraduationCap className="size-5 text-accent-ink" />
            选择学习起点
          </DialogTitle>
          <DialogDescription className="text-sm">
            选择想学的语言和目标，之后可以在「今日学习」里调整。
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={busy}>
          <legend className="mb-2 text-sm font-semibold">学习语言</legend>
          <div className="grid grid-cols-3 gap-2">
            {STUDY_GOAL_TRACK_GROUPS.map(t => (
              <Button key={t.lang} aria-pressed={track === t.lang}
                variant="outline"
                className="h-11 text-sm aria-pressed:border-action aria-pressed:bg-selection aria-pressed:text-selection-ink" onClick={() => selectTrack(t.lang)}>
                {t.label}
                {track === t.lang && <Check aria-hidden className="size-4" />}
              </Button>
            ))}
          </div>
        </fieldset>
        <fieldset disabled={busy}>
          <legend className="mb-2 text-sm font-semibold">主要目标</legend>
          <div className="flex flex-wrap gap-2">
            {findTrackGroup(track).goals.map(goal => (
              <Button key={goal.id} variant="outline" size="sm" aria-pressed={studyGoal === goal.id}
                className="aria-pressed:border-action aria-pressed:bg-selection aria-pressed:text-selection-ink"
                onClick={() => edit({ studyGoal: goal.id })}>
                {goal.label}{studyGoal === goal.id && <Check aria-hidden className="size-4" />}
              </Button>
            ))}
          </div>
          {studyGoal !== 'DAILY_CONVERSATION' && (
            <label className="mt-3 flex items-center gap-2 text-sm">
              <Switch aria-label="同时练习日常交流" checked={draft.conversationGoal}
                onCheckedChange={conversationGoal => edit({ conversationGoal })} />
              同时练习日常交流
            </label>
          )}
          {studyGoal !== draft.savedGoal && draft.hasExamDetails && (
            <p role="status" className="mt-2 text-sm text-ink-soft">保存新目标将清除原考试目标分和日期。</p>
          )}
        </fieldset>
        <fieldset disabled={busy}>
          <legend className="mb-2 text-sm font-semibold">当前水平（自评）</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {LEARNER_LEVELS.map(l => (
              <Button key={l.id} aria-pressed={selectedLevel === l.id}
                variant="outline"
                onClick={() => edit({ learnerLevel: l.id })}
                className="aria-pressed:border-action aria-pressed:bg-selection aria-pressed:text-selection-ink h-auto items-start justify-start whitespace-normal px-3 py-2.5 text-left text-sm">
                <span className="min-w-0 flex-1">{l.label}
                  <span className="mt-1 block text-xs font-normal text-ink-soft">{l.sub}</span>
                </span>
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
