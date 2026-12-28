import React, { useState } from 'react';
import type { QuizQuestionItem } from '../../models/learning.js';
import { QuizRound } from '../practice/QuizRound.js';
import { useQuestionsQuery } from '../../queries/cards-mistakes-questions.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';

export function LocalQuestions({ language }: { language: TrackLanguage }) {
  const query = useQuestionsQuery(undefined, language);
  const [round, setRound] = useState<QuizQuestionItem[] | null>(null);
  const [showAnswers, setShowAnswers] = useState(false);
  if (round) {
    return (
      <section aria-label="本地题库练习" className="space-y-3">
        <Button variant="outline" onClick={() => setRound(null)}>返回题库</Button>
        <QuizRound questions={round} language={language} offline />
      </section>
    );
  }
  return (
    <section className="space-y-3" aria-label="本地题库">
      <h2 className="font-bold text-ink">本地题库</h2>
      {query.isPending && <p role="status">正在读取题库…</p>}
      {query.isError && (
        <div role="alert" className="flex items-center gap-2">
          {query.data ? '刷新失败，以下为上次读取的题目。' : '本地题库读取失败。'}
          <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>重新读取</Button>
        </div>
      )}
      {query.isSuccess && !query.data.length && <p>当前语种和学习进度下暂无可查看的题目。</p>}
      {query.data?.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={query.isError || query.isFetching} onClick={() => {
            setShowAnswers(false);
            setRound(query.data);
          }}>开始练习</Button>
          <Button variant="outline" aria-pressed={showAnswers} onClick={() => setShowAnswers(!showAnswers)}>
            {showAnswers ? '隐藏参考答案' : '查看参考答案'}
          </Button>
        </div>
      ) : null}
      {query.data?.map(item => (
        <article key={item.id} className="space-y-2 rounded-xl border border-line-accent bg-paper-soft p-4 text-sm text-ink">
          <Badge variant="amber">{item.category}</Badge>
          {item.reading && <div className="whitespace-pre-wrap"><h3 className="font-semibold">{item.reading.title}</h3>{item.reading.body}</div>}
          <p className="font-semibold">{item.prompt}</p>
          <p className="whitespace-pre-wrap">{item.content}</p>
          {item.options?.map(option => <p key={option.key}>{option.key} · {option.text}</p>)}
          {item.chunks && <p>{item.chunks.join(' / ')}</p>}
          {showAnswers && <>
            <p className="text-ink-soft">参考答案　{item.correctAnswer}</p>
            <p className="text-ink-soft">{item.explanation}</p>
          </>}
        </article>
      ))}
    </section>
  );
}
