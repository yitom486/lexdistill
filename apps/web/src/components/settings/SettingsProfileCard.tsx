import { Pencil, Flame } from 'lucide-react';
import { Button } from '../ui/button.js';
import { findStudyGoalOption, findTrackGroup, LEARNER_LEVELS } from '../../config/learner-profile-options.js';
import { Badge } from '../ui/badge.js';
import { sound } from '../../utils/audio.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';

/** 学习者画像与打卡入口：展示已保存画像，管理走画像弹窗。 */
export function SettingsProfileCard() {
  const profile = useUserProfileStore((s) => s.profile);
  const dailyTask = useUserProfileStore((s) => s.dailyTask);
  const setProfileModalOpen = useUserProfileStore((s) => s.setProfileModalOpen);

  const goal = findStudyGoalOption(profile.studyGoal, profile.targetLanguage);
  const level = LEARNER_LEVELS.find(option => option.id === profile.learnerLevel);
  return (
    <section className="space-y-6 rounded-2xl border border-line-hairline bg-surface p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-full bg-selection text-xl font-semibold text-selection-ink">
          {profile.displayName.slice(0, 1) || '学'}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-semibold">{profile.displayName || '学员'}</h2>
          <p className="text-[13px] text-ink-ghost">学习者画像与打卡</p>
        </div>
        <Button className="rounded-lg" onClick={() => { sound.playClick(); setProfileModalOpen(true); }}>
          <Pencil className="size-3.5" />编辑档案
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-y border-line-hairline py-5">
        <Badge variant="outline" className="border-line bg-selection text-selection-ink">
          {findTrackGroup(profile.targetLanguage).label} · {level?.label}
        </Badge>
        <p className="text-sm text-ink-mute">
          {goal?.label ?? profile.studyGoal}
          {profile.conversationGoal && profile.studyGoal !== 'DAILY_CONVERSATION' && ' · 日常交流'}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-5 text-sm @min-[42rem]/work:grid-cols-4">
        {[
          ['连续学习', profile.streakDays + ' 天'],
          ['今日答题', dailyTask.quizzesCount + ' / ' + dailyTask.dailyGoalQuizzes],
          ['今日复习', dailyTask.cardsReviewedCount + ' / ' + dailyTask.dailyGoalCards],
          ['每日新词目标', profile.dailyGoalNewWords + ' 个'],
        ].map(([name, value]) => (
          <div key={name}>
            <dt className="text-ink-ghost">{name}</dt>
            <dd className="mt-1.5 flex items-center gap-1.5 text-xl font-semibold tabular-nums text-ink">
              {name === '连续学习' && <Flame className="size-4 text-ember" />}{value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
