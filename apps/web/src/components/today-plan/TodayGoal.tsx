import { Pencil } from 'lucide-react';
import { findStudyGoalOption, LEARNER_LEVELS } from '../../config/learner-profile-options.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { Button } from '../ui/button.js';

export function TodayGoal({ hasCourse }: { hasCourse: boolean }) {
  const profile = useUserProfileStore(s => s.profileLoaded ? s.profile : null);
  const edit = useUserProfileStore(s => s.setProfileModalOpen);
  if (!profile) return null;
  const { studyGoal, targetLanguage, conversationGoal, learnerLevel, examDate, examTargetScore } = profile;
  const goal = findStudyGoalOption(studyGoal, targetLanguage);
  const level = LEARNER_LEVELS.find(item => item.id === learnerLevel);
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-label="当前学习目标">
    <span className="font-medium text-accent-ink">{goal?.label ?? studyGoal}
      {conversationGoal && studyGoal !== 'DAILY_CONVERSATION' && ' ＋ 日常交流'}
    </span>
    <span className="text-ink-soft">学习档位 · {level?.label}</span>
    {examTargetScore != null && <span className="text-ink-soft">目标分 {examTargetScore}</span>}
    {examDate && <span className="text-ink-soft">考试日期 {examDate}</span>}
    <Button variant="ghost" size="sm" className="ml-auto" onClick={() => edit(true)}>
      <Pencil aria-hidden className="size-3.5" />调整目标
    </Button>
    {hasCourse && (learnerLevel === 'INTERMEDIATE' || learnerLevel === 'ADVANCED') && (
      <span className="w-full text-xs text-ink-mute">学习档位影响今日推荐，课程按已掌握的单元推进。</span>
    )}
  </div>;
}
