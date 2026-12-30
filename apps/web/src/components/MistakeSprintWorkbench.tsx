import React, { useState } from 'react';
import { AnimatePresence, domAnimation, LazyMotion, m as motion } from 'framer-motion';
import { Flame } from 'lucide-react';
import { sound } from '../utils/audio.js';
import type { AiTutorContext } from './AiTutorDrawer.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import type { TrackLanguage } from '../learning/learning-shell.js';
import { useMistakesQuery } from '../queries/cards-mistakes-questions.js';
import { Button } from './ui/button.js';
import { ShimmerButton } from './magicui/index.js';
import { PlanIntentBanner } from './PlanIntentBanner.js';
import { useMistakeSprint } from './mistake-sprint/useMistakeSprint.js';
import { SprintRunner } from './mistake-sprint/SprintRunner.js';
import { MistakeList, type MistakeFilterState } from './mistake-sprint/MistakeList.js';

interface MistakeSprintWorkbenchProps {
  offlineLanguage?: TrackLanguage;
  onOpenTutor?: ((context: AiTutorContext) => void) | undefined;
}

/**
 * 错题冲刺工作台：容器只做查询状态与筛选编排，
 * 冲刺交互归 useMistakeSprint，展示归 SprintRunner/MistakeList。
 */
export const MistakeSprintWorkbench: React.FC<MistakeSprintWorkbenchProps> = (props) => {
  const userId = useUserProfileStore(s => s.profile.userId);
  const language = useUserProfileStore(s => s.profile.targetLanguage);
  return <Mistakes key={userId + ':' + (props.offlineLanguage ?? language)} {...props} />;
};

function Mistakes({ onOpenTutor, offlineLanguage }: MistakeSprintWorkbenchProps) {
  const mistakesQuery = useMistakesQuery(undefined, offlineLanguage);
  const mistakes = mistakesQuery.data ?? [];

  const [filterState, setFilterState] = useState<MistakeFilterState>('UNRESOLVED');
  const [selectedTag, setSelectedTag] = useState<string>('ALL');

  const unresolvedMistakes = mistakes.filter((m) => !m.isResolved);
  const resolvedMistakes = mistakes.filter((m) => m.isResolved);
  const sprint = useMistakeSprint(unresolvedMistakes, offlineLanguage);

  return (
    <div className="flex flex-col gap-5 w-full">
      {!offlineLanguage && <PlanIntentBanner />}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-ink">错题本</h1>
          {!mistakesQuery.isPending && !mistakesQuery.isError && (
            <p className="text-sm text-ink-ghost">
              待攻克: {unresolvedMistakes.length} 题 · 已攻克: {resolvedMistakes.length} 题 · 连续答对两次后移出复习列表
            </p>
          )}
        </div>
        {/* 快速发起冲刺大按钮 */}
        {!sprint.isSprintActive && unresolvedMistakes.length > 0 && (
          <ShimmerButton onClick={sprint.handleStartSprint} className="px-5 py-2.5 text-xs font-bold">
            <Flame className="w-4 h-4" />
            <span>发起错题定向冲刺 ({unresolvedMistakes.length})</span>
          </ShimmerButton>
        )}
      </div>

      {mistakesQuery.isPending ? (
        <p role="status" className="py-10 text-center text-sm text-ink-ghost">
          正在读取错题本…
        </p>
      ) : mistakesQuery.isError && !mistakesQuery.data?.length && !sprint.isSprintActive ? (
        <div role="alert" className="py-10 text-center text-sm text-ink-ghost space-y-2">
          <p>错题本读取失败，请重新读取。</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void mistakesQuery.refetch()} className="gap-1 text-xs">
            重新读取
          </Button>
        </div>
      ) : (
        <>
        {mistakesQuery.isError && <p role="alert" className="text-xs text-ink-ghost">更新错题本失败，当前练习和已读取内容仍保留。<Button type="button" size="sm" variant="outline" onClick={() => void mistakesQuery.refetch()}>重新读取</Button></p>}
        <LazyMotion features={domAnimation}>
          <AnimatePresence mode="wait">
            {sprint.isSprintActive && sprint.activeSprintItem ? (
              <SprintRunner key="sprint" sprint={sprint} onOpenTutor={onOpenTutor} />
            ) : !sprint.isSprintActive ? (
              <motion.div key="list">
                <MistakeList
                  mistakes={mistakes}
                  unresolvedCount={unresolvedMistakes.length}
                  resolvedCount={resolvedMistakes.length}
                  filterState={filterState}
                  onFilterChange={(v) => {
                    sound.playClick();
                    setFilterState(v);
                  }}
                  selectedTag={selectedTag}
                  onSelectTag={(tag) => {
                    sound.playClick();
                    setSelectedTag(tag);
                  }}
                  onOpenTutor={onOpenTutor}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
        </LazyMotion>
        </>
      )}
    </div>
  );
};
