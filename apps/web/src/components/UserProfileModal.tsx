import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from './ui/dialog.js';
import { Button } from './ui/button.js';
import { Badge } from './ui/badge.js';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from './ui/select.js';
import { User, Target, Sparkles, CheckCircle2, Languages, Layers } from 'lucide-react';
import { sound } from '../utils/audio.js';
import { Switch } from './ui/switch.js';
import { Input } from './ui/input.js';
import { isExamGoal, type StudyGoal } from '@lexdistill/protocol';
import {
  LEARNER_LEVELS,
  STUDY_GOAL_TRACK_GROUPS,
  findStudyGoalOption,
} from '../config/learner-profile-options.js';
import { useUserProfileForm } from './user-profile/useUserProfileForm.js';
import { DailyGoalSettings } from './user-profile/DailyGoalSettings.js';

export function UserProfileModal({ onSaved }: { onSaved?: () => void }) {
  const {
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
    isSaving, error,
    trackGoals,
    handleSave,
  } = useUserProfileForm(onSaved);

  return (
    <Dialog open={isOpen} onOpenChange={setOpen}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader className="space-y-2">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-tone-amber-500 to-tone-amber-600 flex items-center justify-center text-tone-stone-950 shadow-md">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <DialogTitle className="text-lg font-bold text-ink flex items-center gap-2">
                学情画像与学习目标设定
                <Badge variant="amber" className="text-[10px] font-semibold">
                  动态驱动
                </Badge>
              </DialogTitle>
              <DialogDescription className="text-xs text-ink-ghost">
                保存后，所选语种会成为主语种。各语种的目标和进度分别保留。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {/* 1. 昵称设定 */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-ink-mute flex items-center gap-1.5">
              <User className="w-3.5 h-3.5 text-tone-amber-500" />
              学员昵称
            </label>
            <div className="relative">
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="例如：极光学者、冲刺N1小能手"
                maxLength={24}
                className="w-full h-10 px-3.5 rounded-xl border border-line-soft bg-surface-clay text-sm text-ink focus:outline-none focus:ring-2 focus:ring-tone-amber-500o40 focus:border-tone-amber-500 transition-all shadow-xs"
              />
            </div>
          </div>

          {/* 2. 目标选择：语种大类 → 赛道子项 */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-ink-mute flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Target className="w-3.5 h-3.5 text-tone-amber-500" />
                学习目标
              </span>
              <span className="text-[11px] text-accent-ink">
                {findStudyGoalOption(studyGoal, goalTrack)?.label}
              </span>
            </label>

            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] text-ink-ghost">
                <Languages className="w-3.5 h-3.5" />
                <span>先选目标语种，再选具体赛道</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {STUDY_GOAL_TRACK_GROUPS.map((group) => {
                  const active = goalTrack === group.lang;
                  return (
                    <button
                      key={group.lang}
                      disabled={isSaving}
                      aria-pressed={active}
                      type="button"
                      onClick={() => handleTrackChange(group.lang)}
                      className={`px-2.5 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                        active
                          ? 'border-tone-amber-500 bg-wash-amber-500o10-amber-500o15 text-ink-amber-900-amber-200 shadow-xs'
                          : 'border-line-soft bg-surface-clay hover:border-line-stone-300-stone-700 text-ink-faint-soft'
                      }`}
                    >
                      <div className="text-xs font-bold">{group.label}</div>
                      <div className="text-[10px] opacity-70 mt-0.5 truncate">{group.hint}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <Select
              value={studyGoal}
              onValueChange={(val) => {
                if (val) setStudyGoal(val as StudyGoal);
              }}
            >
              <SelectTrigger className="h-10">
                <SelectValue placeholder="选择该语种下的备考赛道..." />
              </SelectTrigger>
              <SelectContent>
                {trackGoals.map((goal) => (
                  <SelectItem key={goal.id} value={goal.id}>
                    <div className="flex flex-col py-0.5 text-left">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-xs">{goal.label}</span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-wash-amber-500o15 text-accent-ink-strong font-mono uppercase">
                          {goal.lang}
                        </span>
                      </div>
                      <span className="text-[11px] text-ink-hint">
                        {goal.desc}
                      </span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {studyGoal !== 'DAILY_CONVERSATION' && (
              <label className="flex items-center justify-between gap-3 text-sm text-ink">
                同时练习日常交流
                <Switch aria-label="同时练习日常交流" checked={conversationGoal} onCheckedChange={setConversationGoal} />
              </label>
            )}
            {isExamGoal(studyGoal) && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input label="目标分数（选填）" type="number" min={0} step={studyGoal === 'IELTS' ? 0.5 : 1}
                  max={studyGoal === 'IELTS' ? 9 : studyGoal.startsWith('JLPT_') ? 180 : undefined}
                  placeholder="尚未设置" value={score} onChange={setScore} />
                <Input label="考试日期（选填）" type="date" value={examDate} onChange={setExamDate} />
              </div>
            )}
          </div>

          {/* 3. 语言掌握阶段 */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-ink-mute flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-tone-amber-500" />
              学习档位（可按自评调整，定级通过后会更新）
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {LEARNER_LEVELS.map((lvl) => {
                const isSelected = learnerLevel === lvl.id;
                return (
                  <button
                    key={lvl.id}
                    type="button"
                    onClick={() => {
                      sound.playClick();
                      setLearnerLevel(lvl.id);
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected
                        ? 'border-tone-amber-500 bg-wash-amber-500o10-amber-500o15 text-ink-amber-900-amber-200 shadow-xs'
                        : 'border-line-soft bg-surface-clay hover:border-line-stone-300-stone-700'
                    }`}
                  >
                    <div className="text-xs font-bold truncate">{lvl.label}</div>
                    <div className="text-[10px] text-ink-hint truncate mt-0.5">
                      {lvl.sub}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. 每日打卡门槛配置 */}
          <DailyGoalSettings
            language={goalTrack}
            dailyGoalQuizzes={dailyGoalQuizzes}
            setDailyGoalQuizzes={setDailyGoalQuizzes}
            dailyGoalCards={dailyGoalCards}
            setDailyGoalCards={setDailyGoalCards}
            dailyGoalNewWords={dailyGoalNewWords}
            setDailyGoalNewWords={setDailyGoalNewWords}
            wordLevels={wordLevels}
            setWordLevels={setWordLevels}
          />
        </div>

        {error && <p role="alert" className="text-sm text-ink-rose-800-rose-200">{error}</p>}
        <DialogFooter className="gap-2 sm:gap-0 pt-2">
          <Button
            variant="outline"
            disabled={isSaving}
            size="sm"
            onClick={() => {
              sound.playClick();
              setOpen(false);
            }}
          >
            取消
          </Button>
          <Button
            variant="amber"
            size="sm"
            onClick={handleSave}
            disabled={isSaving}
            className="gap-1.5"
          >
            <CheckCircle2 className="w-4 h-4" />
            {isSaving ? '保存中...' : '保存学情配置'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
