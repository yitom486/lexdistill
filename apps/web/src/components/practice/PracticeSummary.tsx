import type { RunSummaryDTO } from '../../queries/practice-plan.js';
import { Badge } from '../ui/badge.js';

export function PracticeSummary({ report: s }: { report: RunSummaryDTO }) {
  return (
    <div className="rounded-md border border-line-slate-200-slate-700 p-4">
      <div className="mb-2 flex items-center gap-2">
        <Badge variant={s.source === 'ai' ? 'default' : 'secondary'}>{s.source === 'ai' ? 'AI 汇总' : '本地规则汇总'}</Badge>
        <span className="text-xs text-ink-slate-500">{s.generatedAt}</span>
      </div>
      <p className="text-sm">{s.summary}</p>
      <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-ink-slate-600-slate-300">
        <span>已提交 {s.submittedCount}/{s.totalItems}</span>
        <span>已批改 {s.gradedCount}</span>
        <span>正确 {s.correctCount}</span>
        <span>平均分 {s.averageScore}</span>
      </div>
      {s.commonIssues.length > 0 && (
        <div className="mt-3">
          <h4 className="text-xs font-semibold">共性问题</h4>
          <ul className="ml-4 list-disc text-xs text-ink-slate-600-slate-300">
            {s.commonIssues.map((iss) => <li key={iss}>{iss}</li>)}
          </ul>
        </div>
      )}
      <div className="mt-3">
        <h4 className="text-xs font-semibold">下次建议</h4>
        <ul className="ml-4 list-disc text-xs text-ink-slate-600-slate-300">
          {s.nextPlanSuggestions.map((sg, i) => <li key={i}>{sg}</li>)}
        </ul>
      </div>
      {s.failureReason && (
        <p className="mt-3 text-xs text-tone-amber-600">模型不可用已回退本地规则：{s.failureReason}</p>
      )}
    </div>
  );
}
