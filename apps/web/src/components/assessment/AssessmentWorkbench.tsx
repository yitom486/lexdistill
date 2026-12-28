import { formatCheckTime } from './reading-time.js';
import { useState } from 'react';
import { BookOpenCheck, ChevronRight } from 'lucide-react';
import { useReadingProfile, useAssessmentPapers, type AssessmentScope } from '../../queries/assessment.js';
import { Button } from '../ui/button.js';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../ui/tabs.js';
import { useAssessmentNavigation } from './useAssessmentNavigation.js';
import { AssessmentLibraryView } from './AssessmentLibraryView.js';
import { modeName } from './assessment-labels.js';
import { AssessmentPaperView } from './AssessmentPaperView.js';
import { SyllabusPanel } from './SyllabusPanel.js';
import { ImportQuestions } from './ImportQuestions.js';

const action = { resume: '继续阅读小测', start: '开始阅读小测', verify: '尝试独立作答',
  wait: '提前练习新题', fresh: '换材料复测', exhausted: '未见材料不足' };

export function ReadingCheck({ scope }: { scope: AssessmentScope }) {
  const query = useReadingProfile(scope);
  const nav = useAssessmentNavigation(scope);
  if (scope.language !== 'en') return null;
  if (query.isError) return <p role="alert">无法读取复测建议。{query.error.message}<Button variant="ghost" onClick={() => void query.refetch()}>重试</Button></p>;
  if (query.isPending) return <p role="status">正在核对复测记录…</p>;
  const info = query.data;
  return <section className="surface-card flex flex-wrap items-center justify-between gap-5 rounded-2xl p-5 sm:p-6">
    <div className="min-w-0 flex-1 basis-72 space-y-2">
      <p className="flex items-center gap-2 text-xs font-semibold text-accent-ink"><BookOpenCheck className="size-4" />英语阅读小测 · 每次 3 题</p>
      <h3 className="text-xl font-semibold text-ink">原文反驳了，还是没提到？</h3>
      <p className="text-sm text-ink-soft">{info.first.total ? `自报独立首答 ${info.first.correct} / ${info.first.total} 题正确` : '还没有独立首答记录'} · 剩余 {info.remaining} 篇新材料</p>
      {info.recommendation === 'wait' && info.nextCheckAt && <p className="text-xs text-ink-muted">
        建议 {formatCheckTime(info.nextCheckAt)} 后再换材料，提前练习会消耗新题。</p>}
      {info.recommendation === 'exhausted' && <p className="text-xs text-ink-muted">可以从我的试卷重做，重做会单独统计。</p>}
    </div>
    <Button disabled={nav.open.isPending || query.isFetching || info.recommendation === 'exhausted'}
      onClick={() => info.openPaperId ? nav.go(info.openPaperId) : nav.check()}>
      {action[info.recommendation]}<ChevronRight className="size-4" />
    </Button>
    {nav.open.isError && <p role="alert" className="w-full text-sm text-destructive">{nav.open.error.message} 请在我的试卷中核对。</p>}
  </section>;
}

function Papers({ scope }: { scope: AssessmentScope }) {
  const query = useAssessmentPapers(scope);
  const nav = useAssessmentNavigation(scope);
  if (query.isError) return <p role="alert">试卷列表读取失败。<Button variant="outline" onClick={() => void query.refetch()}>重试</Button></p>;
  if (query.isPending) return <p role="status">正在读取试卷…</p>;
  if (!query.data.length) return <p className="p-5 text-sm text-ink-muted">还没有试卷。开卷后可以随时回来续答或复盘。</p>;
  return <ol className="divide-y divide-line">
    {query.data.map(p => <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
      <div>
        <h3 className="font-medium text-ink">{modeName[p.mode]} · {p.count} 题</h3>
        <p className="mt-1 text-xs text-ink-muted">{p.submittedAt ? '已交卷' : '已开卷'} · {new Date(p.submittedAt ?? p.openedAt).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
      </div>
      <Button variant={p.submittedAt ? 'outline' : 'default'} aria-label={(p.submittedAt ? '复盘' : '续答') + modeName[p.mode]} onClick={() => nav.go(p.id)}>
        {p.submittedAt ? '查看复盘' : '继续答题'}
      </Button>
    </li>)}
  </ol>;
}

export function AssessmentWorkbench({ scope }: { scope: AssessmentScope }) {
  const { current } = useAssessmentNavigation(scope);
  const [tab, setTab] = useState('library');
  return <main className="mx-auto w-full max-w-4xl space-y-6 pb-10 text-ink">
    {current?.id ? <AssessmentPaperView scope={scope} id={current.id} ordinal={current.ordinal} /> : <>
      <h2 className="text-2xl font-semibold tracking-tight">题库与测验</h2>
      <ReadingCheck scope={scope} />
      <Tabs value={tab} onValueChange={value => setTab(String(value))}>
        <TabsList aria-label="题库管理">
          <TabsTrigger value="library">题库练习</TabsTrigger>
          <TabsTrigger value="papers">我的试卷</TabsTrigger>
          <TabsTrigger value="syllabus">大纲组卷</TabsTrigger>
          <TabsTrigger value="import">导入题库</TabsTrigger>
        </TabsList>
        <TabsContent value="library" className="mt-4"><AssessmentLibraryView scope={scope} onImport={() => setTab('import')} /></TabsContent>
        <TabsContent value="papers"><Papers scope={scope} /></TabsContent>
        <TabsContent value="syllabus" className="mt-4"><SyllabusPanel scope={scope} /></TabsContent>
        <TabsContent value="import" className="mt-4"><ImportQuestions key={JSON.stringify([scope.userId, scope.language])} scope={scope} /></TabsContent>
      </Tabs>
    </>}
  </main>;
}
