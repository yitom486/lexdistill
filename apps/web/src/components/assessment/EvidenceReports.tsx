import { questionKind, skillLabel } from './assessment-labels.js';
import { useState } from 'react';
import type { PracticeEntry, PracticeGroup } from '@lexdistill/protocol';
import { usePracticeHistory, type AssessmentScope } from '../../queries/assessment.js';
import { Button } from '../ui/button.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs.js';
import { useAssessmentNavigation } from './useAssessmentNavigation.js';
import { PracticeStages } from './PracticeStages.js';
import { ReadingReport } from './ReadingReport.js';

const sources = { writing: '写作与翻译', assessment: '题库与测验', generated: 'AI 出题', quiz: '普通练习', exam: '考试专项', reading: '阅读', review: '复习' };
const conditions = { 'declared-solo': '自报独立', assisted: '借助帮助', unknown: '条件未记录', feedback: '已看反馈' };
const methods = { key: '客观判分', model: '模型批改', self: '自评', ungraded: '待批改', 'grading-failed': '批改失败', unknown: '判分来源未知' };
const exposures = { 'first-recorded': '首次记录', repeat: '重复', unknown: '是否首见未知' };

function sourceLabel({ source, task }: PracticeGroup | PracticeEntry) {
  if (!task) return sources[source];
  const origin = { bundled: '内置小测', file: '文件导入', ai: '已审核 AI 题' }[task.kind];
  const kind = questionKind[task.type];
  return origin + ' · ' + kind + (task.level ? ' · 标注 ' + task.level : ' · 未标级别');
}

function groupSummary(g: PracticeGroup) {
  if (g.conditions) {
    const { soloNew, soloKnown, assisted, unknown } = g.conditions;
    const parts = [['自报独立 · 新材料', soloNew], ['自报独立 · 旧材料', soloKnown],
      ['用了帮助', assisted], ['条件未确认', unknown]] as const;
    return parts.filter(([,v]) => v.total).map(([label,v]) => label + ' ' + v.correct + '/' + v.total).join('　');
  }
  const text = [];
  for (const [label, b] of [['首次记录',g.firstRecorded], ['重做',g.repeated], ['条件或判分不明',g.uncertain]] as const) {
    if (b.total) text.push(label + ' ' + b.correct + '/' + b.total);
  }
  if (g.self) text.push('自评 ' + g.self);
  if (g.model) text.push('模型批改 ' + g.model);
  if (g.ungraded) text.push('待批改 ' + g.ungraded);
  if (g.failed) text.push('批改失败 ' + g.failed);
  return text.join(' · ');
}

function detail(e: PracticeEntry) {
  return [e.day, sourceLabel(e), e.newMaterial === undefined ? null : e.newMaterial ? '新材料' : '旧材料', e.round ? '第 ' + e.round + ' 轮' : null, exposures[e.seen],
    conditions[e.assistance], methods[e.grading],
    e.writing ? '练习评分 ' + e.writing.score + '/100 · ' + e.writing.modelId : null,
    e.correct === null ? null : e.correct + '/' + e.total].filter(Boolean).join(' · ');
}

function AllRecords({ scope }: { scope: AssessmentScope }) {
  const [offset, setOffset] = useState(0);
  const [groups, setGroups] = useState(false);
  const nav = useAssessmentNavigation(scope);
  const query = usePracticeHistory(scope, offset);
  if (query.isError) return <p role="alert">无法核对本机作答记录。<Button variant="outline" onClick={() => void query.refetch()}>重试</Button></p>;
  if (query.isPending) return <p role="status">正在核对作答记录…</p>;
  const data = query.data;
  if (!data.observations) return <p className="text-sm text-ink-muted">当前语种尚无作答记录。未作答的能力保持未知。</p>;
  return <article className="space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-lg font-semibold">共 {data.observations} 条作答记录</h3>
      <Button variant="outline" size="sm" aria-expanded={groups} onClick={() => setGroups(!groups)}>
        {groups ? '返回逐条记录' : '按来源与考点汇总'}</Button>
    </header>
    <p className="text-xs leading-5 text-ink-muted">一条记录可能覆盖多道子题。首次记录只表示本库首次收录。自评、模型批改和未批改记录独立计数，未用于阅读小测估计。日期按 UTC 显示。</p>
    {data.groups.some(g => g.source === 'writing') &&
      <p className="text-xs leading-5 text-ink-muted">写作与翻译按单次练习展示模型评分。不同题目和模型的分数不能直接比较，不换算为能力等级。</p>}
    {data.groups.some(g => g.task) && <p className="text-xs leading-5 text-ink-muted">题库按来源、题型和标注级别分开显示答对数 / 题数。新材料仅指本库首次开卷，导入或审核时可能已经见过。级别未经校准。</p>}
    {groups ? <ul className="max-h-96 divide-y divide-line overflow-auto">
      {data.groups.map(g => <li className="space-y-1 py-3" key={JSON.stringify([g.source, g.skillId, g.task])}>
        <h4 className="break-all text-sm font-medium">{sourceLabel(g)} · {skillLabel(g.skillId)}</h4>
        <p className="text-xs text-ink-muted">{groupSummary(g)}</p>
      </li>)}
    </ul> : <>
      <ol className="divide-y divide-line">
        {data.entries.map((e, i) => {
          const target = e.target;
          return <li key={e.ref} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 space-y-1">
              <h4 className="break-all text-sm font-medium">{skillLabel(e.skillId)}</h4>
              <p className="break-words text-xs leading-5 text-ink-soft">{detail(e)} · {e.ref.slice(0, 8)}</p>
            </div>
            {target && <Button size="sm" variant="outline" aria-label={'打开记录 ' + (offset + i + 1)}
              onClick={() => nav.go(target.paperId, target.ordinal)}>核对原题</Button>}
          </li>;
        })}
      </ol>
      {data.observations > 10 && <div className="flex flex-wrap items-center justify-center gap-3">
        <Button size="sm" variant="outline" disabled={!offset} onClick={() => setOffset(n => Math.max(n - 10, 0))}>上一页</Button>
        <span className="text-xs text-ink-muted">{offset + 1}–{offset + data.entries.length} / {data.observations}</span>
        <Button size="sm" variant="outline" disabled={offset + 10 >= data.observations} onClick={() => setOffset(n => n + 10)}>下一页</Button>
      </div>}
    </>}
    <p className="text-xs text-ink-muted">{data.algorithmId} {data.algorithmVersion} · {data.inputVersion.slice(0, 8)}</p>
  </article>;
}

export function EvidenceReports({ scope }: { scope: AssessmentScope }) {
  const en = scope.language === 'en';
  return <section aria-label="作答与复测" className="surface-card space-y-4 rounded-2xl p-5 text-ink sm:p-6">
    <Tabs defaultValue={en ? 'reading' : 'records'}>
      <TabsList aria-label="学情依据">
        {en && <TabsTrigger value="reading">英语阅读小测</TabsTrigger>}
        <TabsTrigger value="stages">分项进度</TabsTrigger>
        <TabsTrigger value="records">全部作答依据</TabsTrigger>
      </TabsList>
      {en && <TabsContent value="reading" className="mt-4"><ReadingReport scope={scope} /></TabsContent>}
      <TabsContent value="stages" className="mt-4"><PracticeStages key={JSON.stringify([scope.userId, scope.language])} scope={scope} label={sourceLabel} /></TabsContent>
      <TabsContent value="records" className="mt-4"><AllRecords scope={scope} /></TabsContent>
    </Tabs>
  </section>;
}
