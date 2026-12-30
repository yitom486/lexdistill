import { type ComponentType, useMemo, useState } from 'react';
import type { VocabularyEntry } from '@lexdistill/protocol';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { StudySpeakButton } from './audio/StudySpeakButton.js';
import { getWordUsageList } from '../queries/vocabulary.js';

function WordExplanation({
  word,
  readOnly,
  title,
  content,
}: {
  word: VocabularyEntry;
  readOnly: boolean;
  title: string;
  content: NonNullable<VocabularyEntry['learning']>;
}) {
  return (
    <div className="border-t border-line pt-3">
      <dt className="text-xs font-semibold uppercase tracking-wide text-ink-muted">{title}</dt>
      <dd className="mt-1 space-y-2 text-sm leading-relaxed">
        {content.explanation && <p>{content.explanation}</p>}
        {content.scenarios?.map((scenario, index) => (
          <div key={index} className="rounded-lg bg-paper-soft px-3 py-2">
            <p className="font-semibold">{scenario.title}</p>
            {scenario.dialogue.map((line, index) => (
              <div key={index} className="mt-1 flex items-start justify-between gap-2">
                <p>
                  <span className="text-ink-muted">{line.speaker}：</span>
                  {line.text}
                  {line.translation && <span className="block text-ink-muted">{line.translation}</span>}
                </p>
                {!readOnly && (
                  <StudySpeakButton
                    text={line.text}
                    language={word.language}
                    scopeKey={word.id}
                    speaker={line.speaker}
                    label={`朗读对话：${line.text}`}
                  />
                )}
              </div>
            ))}
            {scenario.note && <p className="mt-1 text-ink-muted">{scenario.note}</p>}
          </div>
        ))}
        {!!content.pitfalls?.length && (
          <ul className="list-disc space-y-0.5 pl-5">
            {content.pitfalls.map((pitfall, index) => (
              <li key={index}>{pitfall}</li>
            ))}
          </ul>
        )}
        {content.quiz && (
          <div className="rounded-lg border border-line px-3 py-2">
            <p className="font-semibold">小测：{content.quiz.prompt}</p>
            <p className="mt-1">参考：{content.quiz.answer}</p>
            {content.quiz.explanation && <p className="mt-0.5 text-ink-muted">{content.quiz.explanation}</p>}
          </div>
        )}
      </dd>
    </div>
  );
}

/** 通用讲解与课内讲解分别呈现，保留每条课内讲解的来源。 */
export type WordAiSlot = ComponentType<{ word: VocabularyEntry }>;

export function WordStudyDetail({ word, readOnly = false, aiPanel: WordAiPanel }: {
  word: VocabularyEntry;
  readOnly?: boolean;
  aiPanel?: WordAiSlot | undefined;
}) {
  const [aiOpen, setAiOpen] = useState(false);
  const meanings = useMemo(
    () => [...new Set([word.meaning, ...word.sources.map((source) => source.meaning)].filter(Boolean))],
    [word]
  );
  const usages = useMemo(() => getWordUsageList(word.sources), [word]);
  const examples = useMemo(() => {
    const seen = new Set<string>();
    return word.sources
      .flatMap((source) => source.examples)
      .filter((example) => {
        const key = `${example.text}‖${example.translation ?? ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 6);
  }, [word]);
  const pos = word.sources.map((source) => source.partOfSpeech).find(Boolean);
  return (
    <div className="mt-3 rounded-xl border border-line bg-paper p-4" aria-label={`单词学习：${word.word}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <strong className="text-xl">{word.word}</strong>
        {word.reading && <span className="text-sm text-ink-muted">{word.reading}</span>}
        {!readOnly && (
          <StudySpeakButton
            text={word.language === 'ja' && word.reading.trim() ? word.reading : word.word}
            language={word.language}
            scopeKey={word.id}
            label={`朗读单词：${word.word}`}
            caption="听发音"
            variant="outline"
          />
        )}
        {word.level && <Badge variant="outline">{word.level}</Badge>}
        {pos && <Badge variant="secondary">{pos}</Badge>}
      </div>
      <dl className="mt-3 space-y-3">
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-ink-muted">意思</dt>
          <dd className="mt-1 text-sm leading-relaxed">{meanings.join('；')}</dd>
        </div>
        {usages.length > 0 && (
          <div className="border-t border-line pt-3">
            <dt className="text-xs font-semibold uppercase tracking-wide text-ink-muted">用法</dt>
            <dd className="mt-1 space-y-1 text-sm leading-relaxed">
              {usages.map((usage, index) => (
                <p key={index}>{usage}</p>
              ))}
            </dd>
          </div>
        )}
        {examples.length > 0 && (
          <div className="border-t border-line pt-3">
            <dt className="text-xs font-semibold uppercase tracking-wide text-ink-muted">例句</dt>
            <dd className="mt-1 space-y-2">
              {examples.map((example, index) => (
                <figure key={index} className="rounded-lg bg-paper-soft px-3 py-2 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <blockquote>{example.text}</blockquote>
                    {!readOnly && (
                      <StudySpeakButton
                        text={example.text}
                        language={word.language}
                        scopeKey={word.id}
                        label={`朗读例句：${example.text}`}
                      />
                    )}
                  </div>
                  {example.translation && (
                    <figcaption className="mt-0.5 text-ink-muted">{example.translation}</figcaption>
                  )}
                </figure>
              ))}
            </dd>
          </div>
        )}
        {word.learning && (
          <WordExplanation word={word} readOnly={readOnly} title="AI 讲解" content={word.learning} />
        )}
        {word.sources.map(
          (source) =>
            source.learning && (
              <WordExplanation
                key={source.textbookVocabularyId}
                word={word}
                readOnly={readOnly}
                title={`AI 讲解 · ${source.bookTitle} · ${source.chapterTitle}`}
                content={source.learning}
              />
            )
        )}
      </dl>
      {!readOnly && WordAiPanel && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <Button size="sm" onClick={() => setAiOpen((open) => !open)} aria-expanded={aiOpen}>
            {aiOpen ? '收起追问' : '问 AI'}
          </Button>
          {!word.learning && (
            <Button size="sm" variant="outline" onClick={() => setAiOpen(true)}>
              AI 讲解
            </Button>
          )}
          {!usages.length && !examples.length && (
            <span className="text-xs text-ink-muted">暂无用法与例句，新导入的教材会自动补充。</span>
          )}
        </div>
      )}
      {!readOnly && WordAiPanel && aiOpen && <WordAiPanel word={word} />}
    </div>
  );
}
