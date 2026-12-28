import { useState, type ReactNode } from 'react';
import { useKanaStudio } from '../../hooks/useKanaStudio.js';
import { useCurriculumHangulQuery } from '../../queries/kana-hangul-queries.js';
import { Button } from '../ui/button.js';
import { KanaRecognitionExercise } from '../kana-studio/KanaRecognitionExercise.js';
import { KanaWordExercise } from '../kana-studio/KanaWordExercise.js';
import { HangulLetterDrill } from '../hangul/HangulLetterDrill.js';
import { HangulWordDrill } from '../hangul/HangulWordDrill.js';
import { HangulReport } from '../hangul/HangulReport.js';
import { useHangulDrill } from '../hangul/useHangulDrill.js';

type PracticeProps = { exit: () => void; children: ReactNode };

function KanaPractice({ exit, children }: PracticeProps) {
  const state = useKanaStudio(undefined, true);
  const start = (mode: 'KANA_TO_ROMAJI' | 'WORD_MEANING') => {
    state.setDrillMode(mode);
    state.setIsDrillActive(true);
  };
  if (!state.isDrillActive) return <><div className="flex gap-2">
    <Button variant="outline" onClick={() => start('KANA_TO_ROMAJI')}>假名自测</Button>
    <Button variant="outline" onClick={() => start('WORD_MEANING')}>单词自测</Button>
  </div>{children}</>;
  const queue = state.adaptiveKanaQueueQuery;
  return <div className="space-y-2">
    <Button variant="outline" disabled={state.practiceMutation.isPending} onClick={exit}>结束自测</Button>
    {state.isWordMode ? <KanaWordExercise state={state} offline /> :
      queue.isError ? <p role="alert">{queue.error.message}
        <Button variant="outline" onClick={() => void queue.refetch()}>重试组题</Button>
      </p> : queue.isPending ? <p role="status">正在组题…</p> :
      !state.currentDrillKana ? <p>暂无可练习的假名。</p> : <KanaRecognitionExercise state={state} offline />}
  </div>;
}

function HangulPractice({ exit, children }: PracticeProps) {
  const table = useCurriculumHangulQuery();
  const items = table.data ?? [];
  const drill = useHangulDrill({ pool: items, allHangul: items });
  if (!drill.isDrillActive) return <><div className="flex gap-2">
    <Button variant="outline" disabled={!items.length} onClick={() => drill.startMode('JAMO_TO_ROMA')}>韩文字母自测</Button>
    <Button variant="outline" onClick={() => drill.startMode('WORD_MEANING')}>单词自测</Button>
  </div>{children}</>;
  if (drill.roundDone) return <HangulReport accuracy={drill.accuracy} answered={drill.drillAnswered}
    correct={drill.drillCorrect} isWordMode={drill.isWordMode} writeFailed={drill.writeFailed}
    onRestart={drill.startDrill} onExit={exit} />;
  return <div className="space-y-2">
    <Button variant="outline" disabled={drill.savePending} onClick={exit}>结束自测</Button>
    {drill.isWordMode ? <HangulWordDrill drill={drill} /> : <HangulLetterDrill drill={drill} />}
  </div>;
}

export function LocalDrills({ language, children }: { language: 'ja' | 'ko'; children: ReactNode }) {
  const [round, setRound] = useState(0);
  const Practice = language === 'ja' ? KanaPractice : HangulPractice;
  return <Practice key={round} exit={() => setRound(n => n + 1)}>{children}</Practice>;
}
