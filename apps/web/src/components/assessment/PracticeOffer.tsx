import { useState } from 'react';
import { PracticeSetSize, type RecommendedPractice } from '@lexdistill/protocol';
import { Button } from '../ui/button.js';
import { questionKind, questionLabel, skillLabel } from './assessment-labels.js';
import { formatCheckTime } from './reading-time.js';

const reason = {
  transfer: '原题重做答对，换材料验证',
  'transfer-practice': '换材料后仍需巩固',
  recheck: '原题隔日仍答错，换材料巩固', practice: '优先巩固', retest: '换材料复测', collect: '补充独立样本', unknown: '尝试独立作答' };

export function PracticeOffer({ plan, busy, confirm, collapsible = false }: {
  plan: RecommendedPractice; busy: boolean; confirm: (() => void) | undefined; collapsible?: boolean;
}) {
  const [expanded, setExpanded] = useState(!collapsible);
  const transfer = plan.reason === 'transfer' || plan.reason === 'transfer-practice';
  return <>
    <p className="break-words font-medium">{reason[plan.reason]} · {skillLabel(plan.skillId)}</p>
    <p>{plan.kind === 'file' ? '文件导入' : '已审核 AI 题'} · {questionKind[plan.type]} · {plan.level || '未标级别'}
      {plan.recent.total > 0 && (transfer ? ' · 重做后的新材料答对 ' : ' · 新材料最近答对 ') + plan.recent.correct + '/' + plan.recent.total}</p>
    {plan.status === 'short' && <p>本组只有 {plan.available} 篇{transfer ? '未开卷且未保存原文的' : '未开卷'}材料，还缺 {PracticeSetSize - plan.available} 篇。请补充相同题型和难度的材料。</p>}
    {plan.status === 'waiting' && plan.eligibleAt && <p>请在 {formatCheckTime(plan.eligibleAt)} 后刷新，届时再开卷复测。</p>}
    {collapsible && plan.status === 'ready' && <Button variant="outline" size="sm" disabled={busy}
      aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起加练题源' : '查看加练题源'}
    </Button>}
    {expanded && plan.status === 'ready' && <>
      <ol className="space-y-1 text-xs text-ink-soft">
        {plan.items.map(q => <li className="break-all" key={q.originId}>
          {q.label} · {questionLabel(plan.kind, q.originId, q.externalId)} · 第 {q.revision} 版</li>)}
      </ol>
      {confirm && <Button disabled={busy} onClick={confirm}>确认练习 {plan.items.length} 题</Button>}
    </>}
  </>;
}
