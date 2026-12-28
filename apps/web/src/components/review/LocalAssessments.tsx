import { useState } from 'react';
import { useDesktopProgress } from '../../queries/language-profile.js';
import { AssessmentLibraryView } from '../assessment/AssessmentLibraryView.js';
import { PaperEditor } from '../assessment/AssessmentPaperView.js';
import { ImportQuestions } from '../assessment/ImportQuestions.js';
import { NextPractice } from '../assessment/NextPractice.js';
import { ReadingReport } from '../assessment/ReadingReport.js';
import { TodayPracticeCard } from '../today-plan/TodayPracticeCard.js';
import { ArchiveList } from '../assessment/MaterialArchive.js';
import { useMaterialArchive } from '../assessment/useMaterialArchive.js';
import { CoverageDetails, SyllabusEditor } from '../assessment/SyllabusEditor.js';
import { useSyllabusForm } from '../assessment/useSyllabusForm.js';
import type { UseQueryResult } from '@tanstack/react-query';
import {
  useAssessmentPaper, useAssessmentPapers, type AssessmentScope,
} from '../../queries/assessment.js';
import { modeName } from '../assessment/assessment-labels.js';
import { LibraryReview } from '../assessment/PendingReview.js';
import { Button } from '../ui/button.js';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../ui/tabs.js';

function ReadStatus({ query }: { query: UseQueryResult<unknown> }) {
  if (query.isError) return <p role="alert">测评读取失败。{query.error.message}
    <Button variant="outline" onClick={() => void query.refetch()}>重新读取</Button>
  </p>;
  return <p role="status">正在读取测评记录…</p>;
}

function Library({ scope }: { scope: AssessmentScope }) {
  const [id, setId] = useState<string>();
  if (!id) return <AssessmentLibraryView scope={scope} onOpen={setId} />;
  return <div className="space-y-3">
    <Button variant="ghost" onClick={() => setId(undefined)}>返回题库目录</Button>
    <Paper scope={scope} id={id} onOpen={setId} />
  </div>;
}

function Paper({ scope, id, onOpen }: { scope: AssessmentScope; id: string; onOpen: (id: string) => void }) {
  const query = useAssessmentPaper(scope, id);
  if (!query.isSuccess) return <ReadStatus query={query} />;
  return <PaperEditor key={id} paper={query.data} ordinal={0} onLocalOpen={onOpen} reload={() => void query.refetch()} />;
}

function Papers({ scope }: { scope: AssessmentScope }) {
  const query = useAssessmentPapers(scope);
  const [id, setId] = useState<string>();
  if (id) return <div className="space-y-3">
    <Button variant="ghost" onClick={() => setId(undefined)}>返回试卷记录</Button>
    <Paper scope={scope} id={id} onOpen={setId} />
  </div>;
  if (!query.isSuccess) return <ReadStatus query={query} />;
  if (!query.data.length) return <p role="status">暂无试卷记录。</p>;
  return <ol className="divide-y divide-line">{query.data.map(p => <li key={p.id} className="flex items-center justify-between gap-3 py-3">
    <div>
      <h3 className="font-medium">{modeName[p.mode]} · {p.count} 题</h3>
      <p className="text-xs text-ink-muted">开卷于 {new Date(p.openedAt).toLocaleString('zh-CN')}</p>
    </div>
    <Button variant="outline" onClick={() => setId(p.id)}>{p.submittedAt ? '已交卷 · 查看复盘' : '未交卷 · 继续作答'}</Button>
  </li>)}</ol>;
}

function Archive({ scope }: { scope: AssessmentScope }) {
  const archive = useMaterialArchive(scope, true);
  const { load } = archive;
  return <div className="space-y-4">
    <ArchiveList archive={archive} busy={archive.busy} loadVersion={id => load.mutate(id)} readOnly />
    {load.isSuccess && <article className="surface-card space-y-3 break-words rounded-2xl p-5">
      <h3 className="font-semibold">{load.data.material.label} · 第 {load.data.revision} 版</h3>
      <p lang={scope.language} className="whitespace-pre-wrap font-serif leading-8">{load.data.material.text}</p>
      <Button variant="outline" onClick={() => load.reset()}>收起原文</Button>
    </article>}
  </div>;
}

function LocalCoverage({ scope }: { scope: AssessmentScope }) {
  const [paper, setPaper] = useState<string>();
  const form = useSyllabusForm(scope, setPaper);
  if (paper) return <div className="space-y-3">
    <Button variant="ghost" onClick={() => setPaper(undefined)}>返回大纲覆盖</Button>
    <Paper scope={scope} id={paper} onOpen={setPaper} />
  </div>;
  const { coverage } = form;
  return <div className="space-y-4">
    <SyllabusEditor form={form} offline />
    {coverage.isPending && <p role="status">正在核对本机题库…</p>}
    {coverage.isError && <p role="alert">{coverage.error.message}</p>}
    {coverage.isSuccess && <section className="surface-card space-y-3 rounded-2xl p-5" aria-label="覆盖清单">
      <CoverageDetails form={form} />
    </section>}
  </div>;
}

function Suggestions({ scope }: { scope: AssessmentScope }) {
  const active = useDesktopProgress(scope.userId, 'review');
  const [paper, setPaper] = useState<string>();
  if (paper) return <div className="space-y-3">
    <Button variant="ghost" onClick={() => setPaper(undefined)}>返回练习建议</Button>
    <Paper scope={scope} id={paper} onOpen={setPaper} />
  </div>;
  return <div className="space-y-5">
    {!active.isSuccess ? <ReadStatus query={active} /> : active.data.profile.targetLanguage === scope.language
      ? <TodayPracticeCard scope={scope} onViewPaper={setPaper} />
      : <p className="text-sm text-ink-muted">仅为主语种提供今日加练。</p>}
    <NextPractice scope={scope} onOpen={setPaper} />
    {scope.language === 'en' && <ReadingReport scope={scope} onViewPaper={setPaper} />}
  </div>;
}

export default function LocalAssessments(scope: AssessmentScope) {
  return <section className="space-y-4 text-ink" aria-label="测评题库">
    <h2 className="text-xl font-semibold">测评题库</h2>
    <p className="text-sm text-ink-muted">可手动选题、按大纲组卷或接受练习建议，支持保存草稿和交卷，在试卷记录中续答或复盘。待审题可直接核对，模型盲答需打开完整模式。</p>
    <Tabs defaultValue="library">
      <TabsList aria-label="测评内容">
        <TabsTrigger value="library">题库目录</TabsTrigger>
        <TabsTrigger value="papers">试卷记录</TabsTrigger>
        <TabsTrigger value="pending">待审题目</TabsTrigger>
        <TabsTrigger value="coverage">大纲覆盖</TabsTrigger>
        <TabsTrigger value="archive">原文库</TabsTrigger>
        <TabsTrigger value="suggestions">练习建议</TabsTrigger>
        <TabsTrigger value="import">导入与保存</TabsTrigger>
      </TabsList>
      <TabsContent value="import"><ImportQuestions key={scope.language} scope={scope} offline /></TabsContent>
      <TabsContent value="library"><Library scope={scope} /></TabsContent>
      <TabsContent value="papers"><Papers scope={scope} /></TabsContent>
      <TabsContent value="pending"><LibraryReview key={scope.language} scope={scope} offline /></TabsContent>
      <TabsContent value="coverage"><LocalCoverage key={scope.language} scope={scope} /></TabsContent>
      <TabsContent value="suggestions"><Suggestions key={scope.language} scope={scope} /></TabsContent>
      <TabsContent value="archive"><Archive scope={scope} /></TabsContent>
    </Tabs>
  </section>;
}
