import { useRef, useState } from 'react';
import { readingTopics } from '@lexdistill/protocol';
import { useGenerateReadingSetMutation } from '../../queries/reading-news-queries.js';
import { Input } from '../ui/input.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { readingScope } from '../../stores/reading-session.js';
import { toPlainReadingText } from '../../utils/plain-text.js';
import { useReadingPosition } from '../reading/useReadingPosition.js';
import { useReadingRound } from '../reading/useReadingRound.js';
import { ReadingQuestionPanel } from '../reading/ReadingQuestionPanel.js';
import { Button } from '../ui/button.js';

const languages = { en: 'EN', ja: 'JA', ko: 'KO' } as const;

function LocalReadingCreator({
  userId,
  language,
  select,
}: {
  userId: string;
  language: (typeof languages)[TrackLanguage];
  select: (id: string) => void;
}) {
  const [topic, setTopic] = useState<string>(readingTopics[language]);
  const [level, setLevel] = useState('2');
  const generate = useGenerateReadingSetMutation(userId);
  const difficulty = Number(level);
  const invalid = !topic.trim() || !Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5;
  return (
    <>
      <div className="flex flex-wrap items-end gap-2">
        <Input
          label="练习主题"
          maxLength={200}
          value={topic}
          onChange={setTopic}
          disabled={generate.isPending}
        />
        <Input
          label="难度（1–5）"
          className="w-24"
          type="number"
          min={1}
          max={5}
          step={1}
          value={level}
          onChange={setLevel}
          disabled={generate.isPending}
        />
        <Button
          variant="outline"
          disabled={invalid || generate.isPending}
          onClick={() =>
            generate.mutate(
              { origin: 'ai', topic: topic.trim(), difficulty, language },
              { onSuccess: (set) => select(set.id) }
            )
          }
        >
          {generate.isPending ? '正在创建…' : '创建本地练习'}
        </Button>
      </div>
      {generate.error && <p role="alert">{generate.error.message}</p>}
    </>
  );
}

export default function LocalReading({ language, userId }: { language: TrackLanguage; userId: string }) {
  const lang = languages[language];
  const { origin, setOrigin, setsQuery, combinedSets, activeSet, setActiveSetId, positionError } =
    useReadingPosition(userId, lang);
  const questionRef = useRef<HTMLDivElement>(null);
  const round = useReadingRound(activeSet, userId, readingScope(userId, origin, lang, activeSet?.id));
  const plainBody = activeSet ? toPlainReadingText(activeSet.body) : '';
  return (
    <section aria-label="阅读练习" className="space-y-4 text-sm text-ink">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" aria-pressed={origin === 'ai'} onClick={() => setOrigin('ai')}>
          本地篇目
        </Button>
        <Button variant="outline" aria-pressed={origin === 'news'} onClick={() => setOrigin('news')}>
          已保存新闻
        </Button>
      </div>
      {origin === 'ai' && setsQuery.isSuccess && (
        <LocalReadingCreator
          key={userId + ':' + lang}
          userId={userId}
          language={lang}
          select={setActiveSetId}
        />
      )}
      {positionError && <p role="alert">本机未能保存篇目位置。</p>}
      {setsQuery.isError && (
        <div role="alert">
          {setsQuery.data && '当前显示上次读取的内容。'}
          {setsQuery.error.message}
          <Button variant="outline" onClick={() => void setsQuery.refetch()}>
            重新读取
          </Button>
        </div>
      )}
      {setsQuery.isPending && <p role="status">正在读取篇目…</p>}
      {setsQuery.isSuccess && !activeSet && <p>当前语种和来源暂无篇目。</p>}
      {activeSet && (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="选择篇目">
            {combinedSets.map((set) => (
              <Button
                key={set.id}
                variant={set.id === activeSet.id ? 'amber' : 'outline'}
                className="h-auto whitespace-normal"
                aria-pressed={set.id === activeSet.id}
                onClick={() => setActiveSetId(set.id)}
              >
                {set.title}
              </Button>
            ))}
          </div>
          <article className="space-y-2 rounded-xl border border-line p-4">
            <p className="text-xs text-ink-muted">{activeSet.sourceLabel}</p>
            <p className="whitespace-pre-wrap break-words leading-relaxed">{plainBody}</p>
          </article>
          <ReadingQuestionPanel
            session={{ ...round, activeSet, userId, plainBody }}
            questionRef={questionRef}
          />
        </>
      )}
    </section>
  );
}
