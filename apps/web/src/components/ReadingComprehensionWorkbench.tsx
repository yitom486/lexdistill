import React, { useRef, useState } from 'react';
import { Button } from './ui/button.js';
import { ResizableSplitPane } from './ui/resizable-split-pane.js';
import { sound } from '../utils/audio.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import { NEWS_TOPICS } from '@lexdistill/protocol';
import { useNewsTopicsQuery } from '../queries/reading-news-queries.js';
import type { AiTutorContext } from './AiTutorDrawer.js';
import { PlanIntentBanner } from './PlanIntentBanner.js';
import { readingScope } from '../stores/reading-session.js';
import { useReadingLayout } from './reading/useReadingLayout.js';
import { useReadingSession } from './reading/useReadingSession.js';
import { ReadingToolbar } from './reading/ReadingToolbar.js';
import { PassagePanel } from './reading/PassagePanel.js';
import { ReadingQuestionPanel } from './reading/ReadingQuestionPanel.js';

interface ReadingComprehensionWorkbenchProps {
  onOpenTutor?: (ctx: AiTutorContext) => void;
}

/**
 * 阅读理解工作台：容器只做来源/语种状态与加载编排，
 * 会话交互归 useReadingSession，展示归 Toolbar/Passage/Question 三列。
 */
export function ReadingComprehensionWorkbench({
  onOpenTutor,
}: ReadingComprehensionWorkbenchProps) {
  const shell = useLearningShell();
  const splitRatio = usePreferencesStore((s) => s.readingSplitRatio);
  const setReadingSplitRatio = usePreferencesStore((s) => s.setReadingSplitRatio);
  const furiganaEnabled = usePreferencesStore((s) => s.furiganaEnabled);
  const toggleFurigana = usePreferencesStore((s) => s.toggleFurigana);

  // 阅读内容由当前学习轨道决定，不在工作台内提供跨语言切换。
  const readingLanguage = shell.defaultReadingLang;
  const [aiDifficulty, setAiDifficulty] = useState('2');
  const [newsTopic, setNewsTopic] = useState('world');

  // TanStack Query 服务端状态对接
  const { data: newsTopics = NEWS_TOPICS } = useNewsTopicsQuery();
  const passageRef = useRef<HTMLDivElement | null>(null);
  const session = useReadingSession({ readingLanguage, passageRef });
  const questionRef = useReadingLayout(passageRef,
    readingScope(session.userId, session.origin, readingLanguage, session.activeSet?.id));

  // 切换篇目来源
  const switchOrigin = (next: 'ai' | 'news') => {
    sound.playClick();
    session.stopAudio();
    session.setOrigin(next);
  };

  const setsQuery = session.setsQuery;
  const subtitle = shell.featureFlags.koreanInterim
    ? '韩语新闻取自公开 RSS，无法获取时可继续学习已保存的篇目。'
    : '选中文字可查词、做闪卡或向助教提问。';

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <PlanIntentBanner />
      <ReadingToolbar
        session={session}
        origin={session.origin}
        onSwitchOrigin={switchOrigin}
        readingLanguage={readingLanguage}
        aiDifficulty={aiDifficulty}
        onDifficultyChange={setAiDifficulty}
        newsTopic={newsTopic}
        onNewsTopicChange={setNewsTopic}
        newsTopics={newsTopics}
        subtitle={subtitle}
      />

      {session.positionError && <p role="alert" className="text-sm text-ink-mute">无法保存本机阅读位置，重新打开时可能需要手动选择篇目。</p>}
      {setsQuery.isPending ? (
        <p role="status" className="py-10 text-center text-sm text-ink-ghost">
          正在读取篇目…
        </p>
      ) : setsQuery.isError && !setsQuery.data?.length ? (
        <div role="alert" className="py-10 text-center text-sm text-ink-ghost space-y-2">
          <p>阅读篇目读取失败，请重试。</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void setsQuery.refetch()} className="gap-1 text-xs">
            重新读取
          </Button>
        </div>
      ) : (
        <>
        {setsQuery.isError && <p role="alert" className="text-xs text-ink-ghost">更新篇目失败，以下是已读取内容。<Button size="sm" variant="outline" onClick={() => void setsQuery.refetch()}>重新读取</Button></p>}
        <ResizableSplitPane
          ratio={splitRatio}
          onRatioChange={setReadingSplitRatio}
          enableBracketShortcuts
          left={
            <PassagePanel
              session={session}
              passageRef={passageRef}
              emptyHint={shell.copy.readingEmptyHint}
              furiganaEnabled={furiganaEnabled}
              onToggleFurigana={toggleFurigana}
            />
          }
          right={<ReadingQuestionPanel questionRef={questionRef} session={session} {...(onOpenTutor ? { onOpenTutor } : {})} />}
        />
        </>
      )}
    </div>
  );
}
