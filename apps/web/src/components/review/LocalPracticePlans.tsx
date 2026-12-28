import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PracticeBlockSpec, PracticeItemAttempt, PracticePlanRun, TargetLanguageCode } from '@lexdistill/protocol';
import { curriculumOptions } from '../../platform/curriculum.js';
import { AssemblyShortages } from '../practice/AssemblyShortages.js';
import { ReadingPassagePanel } from '../practice/ReadingPassagePanel.js';
import { PracticeRunner } from '../practice/PracticeRunner.js';
import { localPracticeRuns, practiceRunsKey } from '../../platform/practice-plan.js';
import {
  useAssemblePracticeRunMutation, usePracticeTemplatesQuery, usePracticeRunQuery, usePracticeRunItemsQuery, usePracticeRunSummaryQuery,
} from '../../queries/practice-plan.js';
import { BLOCK_KIND_LABELS } from '../practice/practice-plan-editor-options.js';
import { PracticeTemplateManager } from '../practice/PracticePlanPanel.js';
import { PracticeSummary } from '../practice/PracticeSummary.js';
import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';

const status = {
  IN_PROGRESS: '进行中', COMPLETED: '已完成', GRADING: '批改中', ABANDONED: '已放弃',
} satisfies Record<PracticePlanRun['status'], string>;
const attemptStatus = {
  PENDING: '待作答', DRAFT: '草稿', SUBMITTED: '已提交', GRADED: '已批改', GRADING: '批改中', GRADING_FAILED: '批改失败',
} satisfies Record<PracticeItemAttempt['status'], string>;
type Scope = { userId: string; language: TargetLanguageCode };

function describe(blocks: PracticeBlockSpec[]) {
  return blocks.map(b => `${b.title || BLOCK_KIND_LABELS[b.kind]} × ${b.count}`).join(' · ');
}

function Retry({ query, label }: {
  query: { error: Error | null; refetch: () => Promise<unknown> }; label: string;
}) {
  return (
    <div role="alert" className="flex items-center gap-2">
      {query.error?.message || '练习记录读取失败'}
      <Button variant="outline" size="sm" onClick={() => void query.refetch()}>重试{label}</Button>
    </div>
  );
}

function RunDetails({ userId, language, id }: Scope & { id: string }) {
  const assembly = useAssemblePracticeRunMutation(userId, language);
  const progress = usePracticeRunQuery(id, userId, language);
  const items = usePracticeRunItemsQuery(id, userId, language);
  const run = progress.data?.run;
  const summary = usePracticeRunSummaryQuery(run?.status === 'COMPLETED' ? id : null, userId, language);
  if (progress.isError && !progress.data) return <Retry query={progress} label="进度" />;
  if (!run) return <p role="status">正在读取练习进度…</p>;
  const attempts = new Map(progress.data?.attempts.map(row => [row.itemId, row]));
  return (
    <article className="space-y-3">
      {progress.isError && <Retry query={progress} label="进度" />}
      <h3 className="font-semibold">本次练习 · {status[run.status]}</h3>
      <p>{describe(run.blocks)} {run.templateRevision !== undefined && `（模板版本 ${run.templateRevision}）`}</p>
      {run.status === 'COMPLETED' && (summary.isError ? <Retry query={summary} label="汇总" /> :
        summary.data ? <PracticeSummary report={summary.data} /> : <p role="status">正在读取汇总…</p>)}
      {items.isError && <Retry query={items} label="题目" />}
      {assembly.isError && <p role="alert">{assembly.error.message}</p>}
      {run.status === 'IN_PROGRESS' && items.data && (items.data.length > 0 || assembly.data) &&
        <AssemblyShortages run={run} items={items.data} skipped={assembly.data?.skippedBlocks} />}
      {!items.data ? !items.isError && <p role="status">正在读取题目…</p> :
        !items.data.length ? run.status === 'IN_PROGRESS' ? (
          <Button size="sm" disabled={assembly.isPending || progress.isError || items.isError || progress.isFetching || items.isFetching}
            onClick={() => assembly.mutate(id)}>
            {assembly.isPending ? '正在组题…' : assembly.isIdle ? '本地组题' : '重试组题'}
          </Button>
        ) : <p>本次练习没有题目。</p> : run.status === 'IN_PROGRESS' ? (
          <PracticeRunner offline userId={userId} language={language} runId={id}
            items={items.data} attempts={progress.data?.attempts ?? []} />
        ) : (
          <ol className="space-y-2">
            {items.data.map((item, index) => {
              const { question, itemId } = item;
              const attempt = attempts.get(itemId);
              return (
                <li key={itemId} className="space-y-1 break-words rounded-md border border-line-slate-200-slate-700 p-3">
                  <Badge variant="secondary">{attemptStatus[attempt?.status ?? 'PENDING']}</Badge>
                  {question.reading && <ReadingPassagePanel reading={question.reading} />}
                  <p>{index + 1}. {question.prompt}</p>
                  {question.type !== 'LISTENING_DICTATION' && question.content !== question.prompt && <p className="whitespace-pre-wrap">{question.content}</p>}
                  {question.options?.map((option, i) => <p key={i}>{option}</p>)}
                  {attempt?.userAnswer && <p>我的作答　{attempt.userAnswer}</p>}
                  {attempt?.gradingResult?.['source'] === 'rule' && typeof attempt.gradingResult['score'] === 'number' &&
                    <p>规则估分 {attempt.gradingResult['score']}/100</p>}
                  {attempt?.status === 'GRADED' && <p>参考答案　{question.correctAnswer}　{question.explanation}</p>}
                </li>
              );
            })}
          </ol>
        )}
    </article>
  );
}

export default function LocalPracticePlans({ userId, language }: Scope) {
  const templates = usePracticeTemplatesQuery(userId, language);
  const runs = useQuery({
    queryKey: practiceRunsKey(userId, language),
    queryFn: () => localPracticeRuns(language),
    ...curriculumOptions,
  });
  const [selected, select] = useState<string | null>(null);
  const names = new Map(templates.data?.map(t => [t.id, t.name]));
  return (
    <section aria-label="练习计划" className="space-y-4 text-sm text-ink">
      <p>离线可保存草稿、提交主观题并完成混合练习。播放听写音频和 AI 批改请使用完整模式。</p>
      <PracticeTemplateManager userId={userId} language={language} query={templates} onCreated={select} />
      <h3 className="font-semibold">练习记录</h3>
      {runs.isError ? <Retry query={runs} label="列表" /> :
        !runs.data ? <p role="status">正在读取练习记录…</p> :
        !runs.data.length ? <p>当前语种暂无练习记录。</p> : (
          <div className="flex flex-wrap gap-2">
            {runs.data.map(r => (
              <Button key={r.id} size="sm" variant={selected === r.id ? 'secondary' : 'outline'}
                className="h-auto min-h-9 max-w-full whitespace-normal break-words py-2" aria-pressed={selected === r.id} onClick={() => select(r.id)}>
                {status[r.status]} · {new Date(r.startedAt).toLocaleString('zh-CN')} · {r.templateId ? names.get(r.templateId) ?? '历史模板' : '单次练习'}
              </Button>
            ))}
          </div>
        )}
      {selected && runs.data?.some(r => r.id === selected) &&
        <RunDetails key={selected} id={selected} language={language} userId={userId} />}
    </section>
  );
}
