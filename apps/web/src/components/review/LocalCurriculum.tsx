import { useState } from 'react';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { useAdaptiveKanaQueueQuery, useCurriculumHangulQuery, useCurriculumKanaQuery } from '../../queries/kana-hangul-queries.js';
import { useLessonStore } from '../../stores/useLessonStore.js';
import { LocalDrills } from './LocalDrills.js';
import { LessonDialog } from '../LessonDialog.js';
import { Button } from '../ui/button.js';

function KanaLibrary() {
  const table = useCurriculumKanaQuery();
  const queue = useAdaptiveKanaQueueQuery({ limit: 10 });
  const [selected, select] = useState<string>();
  const active = table.data?.find(k => k.id === selected) ?? table.data?.[0];
  return <>
    <h3 className="font-medium">建议复习的平假名</h3>
    {queue.isError ? <p role="alert">{queue.error.message}
      <Button variant="outline" disabled={queue.isFetching} onClick={() => void queue.refetch()}>重试队列</Button>
    </p> : queue.isPending ? <p role="status">正在排列复习顺序…</p> :
      <div className="flex flex-wrap gap-2">{queue.data.map(k =>
        <Button key={k.id} variant="outline" onClick={() => select(k.id)}>{k.hiragana}</Button>)}</div>}
    <h3 className="font-medium">假名表</h3>
    {table.isError && <p role="alert">{table.error.message}
      <Button variant="outline" disabled={table.isFetching} onClick={() => void table.refetch()}>重试假名表</Button>
    </p>}
    {table.isPending && <p role="status">正在读取假名表…</p>}
    {active && <div className="space-y-1 rounded-xl bg-surface border border-line p-3" aria-live="polite">
      <p className="text-lg">{active.hiragana} · {active.katakana} · {active.romaji}</p>
      <p>{active.learningGuide?.soundDescription}</p>
      <p>{active.learningGuide?.memoryTip ?? active.mnemonic}</p>
      <p>{active.learningGuide?.pronunciationTip}</p>
    </div>}
    <div className="grid max-h-72 grid-cols-3 gap-1 overflow-auto sm:grid-cols-5">
      {table.data?.map(k => <Button key={k.id} variant={k.id === active?.id ? 'default' : 'outline'}
        aria-pressed={k.id === active?.id} onClick={() => select(k.id)}>{k.hiragana} {k.katakana} {k.romaji}</Button>)}
    </div>
  </>;
}

function HangulLibrary() {
  const table = useCurriculumHangulQuery();
  if (table.isError) return <p role="alert">{table.error.message}
    <Button variant="outline" disabled={table.isFetching} onClick={() => void table.refetch()}>重试韩文字母表</Button>
  </p>;
  if (table.isPending) return <p role="status">正在读取韩文字母表…</p>;
  return <>
    <h3 className="font-medium">韩文字母表</h3>
    <dl className="grid max-h-96 gap-2 overflow-auto sm:grid-cols-2">
      {table.data.map(h => <div key={h.id} className="rounded-xl bg-surface border border-line p-3">
        <dt className="font-medium">{h.jamo} · {h.name} · {h.romanization}（{h.row}）</dt>
        <dd className="text-ink-muted">{h.mnemonic}</dd>
      </div>)}
    </dl>
  </>;
}

export function LocalCurriculum({ language }: { language: TrackLanguage }) {
  const open = useLessonStore(s => s.open);
  const openLesson = useLessonStore(s => s.openLesson);
  return <section aria-label="本地课程" className="space-y-3 rounded-2xl border border-line p-5 text-sm text-ink">
    <Button onClick={() => openLesson()}>语法讲义</Button>
    {open && <LessonDialog offlineLanguage={language} />}
    {language !== 'en' && <LocalDrills language={language}>
      {language === 'ja' ? <KanaLibrary /> : <HangulLibrary />}
    </LocalDrills>}
  </section>;
}
