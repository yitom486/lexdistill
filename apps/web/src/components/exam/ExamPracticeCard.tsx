import { useState } from 'react';
import { ExamGoalSchema, type ExamGoal } from '@lexdistill/protocol';
import { useExamPractice } from '../../queries/exam-practice.js';
import { Button } from '../ui/button.js';
import { ExamAnswer } from './ExamAnswer.js';
import { ExamReview } from './ExamReview.js';

interface PracticeProps { userId: string; goal: ExamGoal; offline: boolean }

export function ExamPracticeCard({ userId, goal, offline = false }: { userId: string; goal: string; offline?: boolean }) {
  const exam = ExamGoalSchema.safeParse(goal);
  if (!exam.success || !userId) return null;
  return <Practice key={JSON.stringify([userId, goal])} userId={userId} goal={exam.data} offline={offline} />;
}

function Practice({ userId, goal, offline }: PracticeProps) {
  const [open, setOpen] = useState(false);
  return <section aria-label="考试专项" className="surface-card space-y-3 rounded-xl p-4 text-sm text-ink">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{goal === 'IELTS' ? 'IELTS' : 'JLPT N2'} 专项训练</h2>
      <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '收起专项' : '打开专项'}
      </Button>
    </div>
    <p className="text-xs text-ink-muted">本地原创模拟题。只记录单题结果和自评，不折算考试分数，也不改变今日短练习进度。</p>
    {open && <PracticeSession userId={userId} goal={goal} offline={offline} />}
  </section>;
}

function PracticeSession({ userId, goal, offline }: PracticeProps) {
  const { board, submit } = useExamPractice(userId, goal);
  const [selected, setSelected] = useState('');
  const [again, setAgain] = useState(false);
  if (board.isError) return <div role="alert">{board.error.message}
    <Button variant="outline" onClick={() => void board.refetch()}>重新读取</Button></div>;
  if (!board.data) return <p role="status">正在读取专项练习…</p>;
  const { items, latest, target } = board.data;
  const item = items.find(q => q.id === selected);
  const needsAudio = offline && item?.skill === 'listening';
  const receipt = latest.find(r => r.item.id === selected);
  const past = latest.filter(r => !items.some(q => q.id === r.item.id));
  const count = latest.reduce((n, r) => n + r.round, 0);
  const round = (receipt?.round ?? 0) + 1;
  return <div className="space-y-3" aria-busy={submit.isPending}>
    <p className="text-xs text-ink-muted">{target === null ? '未设目标分' : '目标分 ' + target} · 已保存 {count} 次练习</p>
    <div className="flex flex-wrap gap-2" role="group" aria-label="选择专项题型">
      {[...items, ...past.map(r => r.item)].map(q => {
        const record = latest.find(r => r.item.id === q.id);
        return <div key={q.id} className="flex items-center gap-1">
          <Button size="sm" disabled={submit.isPending} aria-pressed={selected === q.id}
            variant={selected === q.id ? 'amber' : 'outline'} onClick={() => {
              submit.reset();
              setSelected(q.id);
              setAgain(false);
            }}>{q.title}</Button>
          {record && <span className="text-xs text-ink-muted">{record.round} 次</span>}
        </div>;
      })}
    </div>
    {receipt && !again ? <ExamReview key={selected + receipt.round} userId={userId} latest={receipt}
      {...(item && !needsAudio ? { retry: () => setAgain(true) } : {})} /> :
      item && needsAudio ? <div className="space-y-2 rounded-lg bg-surface p-3">
        <p>{item.skillFocus}</p>
        <p className="whitespace-pre-wrap">{item.prompt}</p>
        <p className="text-xs text-ink-muted">听力播放需要完整模式，请在完整模式中参加听力练习。</p>
      </div> : item && <ExamAnswer key={selected} item={item} pending={submit.isPending}
        submit={response => submit.mutate({ itemId: item.id, response, round }, { onSuccess: () => setAgain(false) })} />}
    {submit.isError && <p role="alert">{submit.error.message}
      <Button variant="ghost" onClick={() => { submit.reset(); setAgain(false); void board.refetch(); }}>重新读取</Button>
    </p>}
  </div>;
}
