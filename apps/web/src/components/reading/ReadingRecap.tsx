import type { ReadingPassageSet, ReadingQuestion } from '@lexdistill/protocol';
import { useReadingReviewMutation } from '../../queries/reading-news-queries.js';
import { Button } from '../ui/button.js';

function choice(question: ReadingQuestion, key: string) {
  return question.options.find(item => item.key === key)?.text ?? key;
}

export function ReadingRecap({ set, userId }: { set: ReadingPassageSet; userId: string }) {
  const mutation = useReadingReviewMutation(userId, set);
  const { lastAttempt, review } = set;
  if (!lastAttempt) return null;
  const original = review && set.questions[review.index];
  return <section aria-label="阅读记录" className="space-y-2 rounded-xl border border-line-soft p-3 text-sm leading-6">
    <details>
      <summary className="cursor-pointer">上次作答 · {lastAttempt.day} · {lastAttempt.score}/{lastAttempt.answers.length}</summary>
      {set.questions.map((q, i) => {
        const selected = lastAttempt.answers[i];
        if (!selected || selected === q.correctAnswer) return null;
        return <div key={q.id} className="mt-2">
          <p>{q.prompt}</p>
          <p>你的选择为「{choice(q, selected)}」，正确选项为「{choice(q, q.correctAnswer)}」。</p>
          <p className="text-ink-muted">{q.explanation}</p>
        </div>;
      })}
    </details>
    {review && original && <>
      <p>第 {review.round} 轮推断题选了「{choice(original, review.selected)}」。换个情境练习如何判断证据是否充分。</p>
      <p className="text-ink-muted">{original.explanation}</p>
      {review.result ? <div role="status">
        <p>{review.result.day} 独立复测 · {review.result.correct ? '答对' : '仍需练习'}</p>
        <p>{review.question.prompt}</p>
        <p>你选了「{choice(review.question, review.result.answer)}」。{review.question.explanation}</p>
      </div> : review.due ? <>
        <p>隔日复测 · 本地练习</p>
        <p>{review.question.prompt}</p>
        {review.question.options.map(option => <Button variant="outline" key={option.key}
          className="h-auto w-full whitespace-normal text-left" disabled={mutation.isPending}
          onClick={() => mutation.mutate({ setId: set.id, round: review.round, answer: option.key })}>
          {option.text}
        </Button>)}
        {mutation.isError && <p role="alert">复测未确认保存，请重试或重新读取篇目。</p>}
      </> : <p>下一个学习日开放独立复测。现在可以重做原题。</p>}
    </>}
  </section>;
}
