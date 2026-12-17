import type { AnswerAssessment, AssessmentPaper } from '@lexdistill/protocol';
import { Button } from '../ui/button.js';

export const assistance = { 'declared-solo': '独立作答', assisted: '用了帮助', unknown: '不确定' };

export function DraftComparison({ paper, local, resolve }: {
  paper: AssessmentPaper; local: AnswerAssessment; resolve: (local: boolean) => void;
}) {
  const submitted = paper.status === 'submitted';
  return <section className="space-y-3 rounded-xl border border-line-accent bg-surface-dim p-4 text-sm text-ink">
    <h3 role="alert" className="font-semibold">{submitted ? '本机暂存与已交卷答案不同' : '本机暂存和学习库有差异'}</h3>
    <p className="text-ink-soft">{submitted ? '下方复盘以已交卷的答案为准。移除暂存不会改动原卷。'
      : '请选择要继续编辑的版本。保留本机作答后，仍需手动保存或交卷。'}</p>
    <ul className="max-h-52 space-y-2 overflow-auto">
      {local.answers.map((v, i) => v !== paper.answers[i] && <li key={i} className="grid grid-cols-[auto_1fr_1fr] gap-3">
        <span>第 {i + 1} 题</span>
        <span className="min-w-0 break-words">本机 {v || '未答'}</span>
        <span className="min-w-0 break-words">学习库 {paper.answers[i] || '未答'}</span>
      </li>)}
      {local.assistance !== paper.assistance && <li>作答条件 · 本机 {assistance[local.assistance]} · 学习库 {assistance[paper.assistance]}</li>}
    </ul>
    {!submitted && paper.assistance === 'assisted' && <p>两种选择都会保留“用了帮助”。</p>}
    <div className="flex flex-wrap gap-2">
      {!submitted && <Button onClick={() => resolve(true)}>保留本机作答</Button>}
      <Button variant="outline" onClick={() => resolve(false)}>{submitted ? '移除本机暂存' : '采用学习库草稿'}</Button>
    </div>
  </section>;
}
