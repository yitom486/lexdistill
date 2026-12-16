import { useState } from 'react';
import type { ExamReceipt } from '@lexdistill/protocol';
import { useExamReview } from '../../queries/exam-practice.js';
import { Button } from '../ui/button.js';

export function ExamReview({ userId, latest, retry }: { userId: string; latest: ExamReceipt; retry?: () => void }) {
  const [round, setRound] = useState(latest.round);
  const review = useExamReview(userId, latest, round);
  const receipt = review.data;
  return <div className="space-y-3">
    {review.isError ? <div role="alert">{review.error.message}
      <Button variant="outline" onClick={() => void review.refetch()}>重新读取</Button></div> :
      !receipt ? <p role="status">正在读取复盘…</p> : <Evidence receipt={receipt} />}
    <div className="flex flex-wrap gap-2">
      {round > 1 && <Button variant="outline" onClick={() => setRound(round - 1)}>上一轮</Button>}
      {round < latest.round && <Button variant="outline" onClick={() => setRound(round + 1)}>下一轮</Button>}
      {retry && <Button onClick={retry}>再练一次</Button>}
    </div>
  </div>;
}

function Evidence({ receipt }: { receipt: ExamReceipt }) {
  const { item, response, result, round, answeredAt } = receipt;
  return <div role="status" className="space-y-2 break-words rounded-lg bg-surface p-3 leading-relaxed">
    <p className="text-xs text-ink-muted">第 {round} 轮 · {new Date(answeredAt).toLocaleString()} · {item.id}</p>
    <p className="font-medium">{item.skillFocus}</p>
    <p className="whitespace-pre-wrap">{item.prompt}</p>
    {item.kind === 'objective' && result.type === 'key' && response.type === 'choice' && <>
      {item.script && <p>听力原文　{item.script}</p>}
      <strong>{result.correct ? '回答正确' : '回答有误'}</strong>
      <p>我的答案　{item.options[response.index]}</p>
      <p>参考答案　{item.options[result.answerIndex]}</p>
      <p>判定依据　{result.basis}</p>
    </>}
    {result.type === 'self' && response.type === 'reflection' && <>
      <strong>本人自评 · 未估分</strong>
      <p className="whitespace-pre-wrap">{response.text}</p>
      <p>对照维度　{result.basis}</p>
      <p>下次改进　{response.improvement}</p>
    </>}
  </div>;
}
