import React, { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { Loader2, Sparkles } from 'lucide-react';
import { Button } from '../ui/button.js';
import { AssemblyShortages } from './AssemblyShortages.js';
import { PracticeSummary } from './PracticeSummary.js';
import { PracticeRunner, type PracticeRunnerItem } from './PracticeRunner.js';
import { useStudySessionStore } from '../../stores/useStudySessionStore.js';
import { useLessonStore } from '../../stores/useLessonStore.js';
import { usePracticeRunSummaryQuery } from '../../queries/practice-plan.js';
import { useAssemblePracticeRunMutation, usePracticeRunItemsQuery, usePracticeRunQuery } from '../../queries/practice-plan.js';

/** P5：练习运行工作台。装配题目 -> 加载 -> 渲染 PracticeRunner；断点恢复。 */

interface PracticeRunWorkbenchProps {
  runId: string;
  placement?: boolean;
  userId: string;
  language: 'en' | 'ja' | 'ko';
  onCompleted?: () => void;
  onExit?: () => void;
}

export function PracticeRunWorkbench({ runId, userId, language, placement, onCompleted, onExit }: PracticeRunWorkbenchProps) {
  const assemble = useAssemblePracticeRunMutation(userId, language, placement);
  const itemsQuery = usePracticeRunItemsQuery(runId, userId, language);
  const runQuery = usePracticeRunQuery(runId, userId, language);

  // 进入时若尚无题目，自动装配一次：订阅查询 settled 状态，
  // 区分“失败/空数组”，且每个 runId 只自动尝试一次；失败后由用户手动重试。
  const assembleAttempted = useRef<string | null>(null);
  const canAssemble = runQuery.isSuccess && runQuery.data.run?.status === 'IN_PROGRESS'
    && itemsQuery.isSuccess && !itemsQuery.isFetching && !runQuery.isFetching;
  const itemsCount = itemsQuery.data?.length ?? 0;
  const shouldAutoAssemble =
    Boolean(runId) && canAssemble && itemsCount === 0 &&
    assembleAttempted.current !== runId && !assemble.isPending;
  useEffect(() => {
    if (!shouldAutoAssemble) return;
    assembleAttempted.current = runId;
    assemble.mutate(runId, {
        onSuccess: (data) => {
          const skipped = data.skippedBlocks ?? [];
          if (data.totalItems === data.run.blocks.reduce((sum, block) => sum + block.count, 0)) {
            toast.success('已装配练习题目');
          } else if (skipped.some((b) => b.reason === 'NEED_STUDY')) {
            // M2 学习门：新词没讲透，一个都不给，先去讲透。
            toast.warning('有新词还没讲透：先去生词闪卡把它们学透，再回来练', { duration: 6000 });
          } else if (skipped.some((b) => b.reason === 'NEED_LESSON')) {
            // 先讲后测：讲义没学完，一个都不给，先去学讲义（弹窗可直接开）。
            toast.warning('这类题的讲义还没学完：点「去学语法讲义」，学完自动解锁', {
              duration: 6000,
            });
          } else if (data.totalItems > 0) {
            toast.warning(`题量不足，本次共组到 ${data.totalItems} 题`);
          }
        },
        onError: (e) => toast.error('装配题目失败：' + e.message),
      });
  }, [shouldAutoAssemble, runId, assemble]);

  const items: PracticeRunnerItem[] = (itemsQuery.data ?? []).map((d) => ({
    itemId: d.itemId,
    blockId: d.blockId,
    question: d.question,
    gradingMode: d.gradingMode,
  }));

  const attempts = runQuery.data?.attempts ?? [];
  const runStatus = runQuery.data?.run?.status;
  const summaryQuery = usePracticeRunSummaryQuery(runStatus === 'COMPLETED' ? runId : null, userId, language);

  if (assemble.isPending || itemsQuery.isLoading || runQuery.isLoading) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-ink-slate-500">
        <Loader2 className="h-6 w-6 animate-spin" />
        <span className="text-sm">正在装配练习题目…</span>
      </div>
    );
  }

  if (itemsQuery.isError) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-ink-slate-500">
        <span className="text-sm">题目加载失败：{(itemsQuery.error as Error).message}</span>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => itemsQuery.refetch()}>重试</Button>
          {onExit && <Button variant="ghost" size="sm" onClick={onExit}>返回</Button>}
        </div>
      </div>
    );
  }

  if (runQuery.isError && (!runQuery.data || !items.length)) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-ink-slate-500">
        <span className="text-sm">运行记录加载失败：{(runQuery.error as Error).message}</span>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => runQuery.refetch()}>重试</Button>
          {onExit && <Button variant="ghost" size="sm" onClick={onExit}>返回</Button>}
        </div>
      </div>
    );
  }

  if (!runStatus || runStatus === 'ABANDONED' || (runStatus === 'GRADING' && !items.length)) {
    return (
      <div className="space-y-2">
        <p>{runStatus === 'GRADING' ? '正在批改练习' : '本次练习已结束或不可用'}</p>
        {onExit && <Button variant="ghost" size="sm" onClick={onExit}>返回计划</Button>}
      </div>
    );
  }

  if (!items.length && runStatus === 'IN_PROGRESS') {
    const assembleFailed = assemble.isError;
    const needStudy = (assemble.data?.skippedBlocks ?? []).some((b) => b.reason === 'NEED_STUDY');
    const needLesson = (assemble.data?.skippedBlocks ?? []).some(
      (b) => b.reason === 'NEED_LESSON'
    );
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-ink-slate-500">
        <Sparkles className="h-6 w-6" />
        <span className="text-sm">
          {assembleFailed
            ? `题目装配失败：${(assemble.error as Error).message}`
            : needStudy
              ? '新词还没讲透，一个都没放进练习池。先去生词闪卡把它们学透再回来。'
              : needLesson
                ? '这类题的讲义还没学完：先花 2 分钟学完讲义，学完自动解锁，再回来练。'
                : assemble.data?.skippedBlocks?.some(b => b.reason === 'LEVEL_GATE')
                  ? '暂无适合当前等级的题目，请先完成当前阶段的学习。'
                  : '该运行暂无可用题目（可能练习块暂无可用题）。'}
        </span>
        <div className="flex gap-2">
          {needStudy ? (
            <Button
              size="sm"
              onClick={() => {
                useStudySessionStore.getState().setActiveTab('CARDS');
                onExit?.();
              }}
            >
              去生词闪卡讲透 →
            </Button>
          ) : needLesson ? (
            <Button
              size="sm"
              onClick={() => {
                useLessonStore.getState().openLesson(null);
              }}
            >
              去学语法讲义 →
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={!canAssemble || assemble.isPending}
              onClick={() => {
                assembleAttempted.current = runId;
                assemble.mutate(runId);
              }}
            >
              {assemble.isPending ? '装配中…' : '重新装配'}
            </Button>
          )}
          {onExit && <Button variant="ghost" size="sm" onClick={onExit}>返回</Button>}
        </div>
      </div>
    );
  }

  // 完成后复盘视图：COMPLETED 后等待 summary 时展示加载态，失败时可重试，不回退到练习界面
  if (runStatus === 'COMPLETED') {
    if (summaryQuery.isLoading) {
      return (
        <div className="flex flex-col items-center gap-3 py-12 text-ink-slate-500">
          <Loader2 className="h-6 w-6 animate-spin" />
          <span className="text-sm">正在生成练习复盘…</span>
        </div>
      );
    }
    if (summaryQuery.isError) {
      return (
        <div className="flex flex-col items-center gap-3 py-12 text-ink-slate-500">
          <span className="text-sm">复盘加载失败：{(summaryQuery.error as Error).message}</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => summaryQuery.refetch()}>重试</Button>
            {onExit && <Button variant="ghost" size="sm" onClick={onExit}>返回计划</Button>}
          </div>
        </div>
      );
    }
    const s = summaryQuery.data;
    if (!s) {
      return (
        <div className="flex flex-col items-center gap-3 py-12 text-ink-slate-500">
          <Loader2 className="h-6 w-6 animate-spin" />
          <span className="text-sm">正在生成练习复盘…</span>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">练习复盘</h2>
          {onExit && <Button variant="ghost" size="sm" onClick={onExit}>返回计划</Button>}
        </div>
        <PracticeSummary report={s} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">练习运行</h2>
        {onExit && <Button variant="ghost" size="sm" onClick={onExit}>返回计划</Button>}
      </div>
      {runQuery.isError && (
        <div role="alert" className="flex items-center gap-2 text-sm">
          进度刷新失败，当前显示上次记录。{runQuery.error.message}
          <Button size="sm" variant="outline" onClick={() => void runQuery.refetch()}>重新读取进度</Button>
        </div>
      )}
      {runQuery.data?.run && <AssemblyShortages run={runQuery.data.run} items={items} skipped={assemble.data?.skippedBlocks} />}
      <PracticeRunner
        key={`${userId}:${runId}`}
        placement={placement}
        runId={runId}
        userId={userId}
        items={items}
        attempts={attempts}
        language={language}
        onCompleted={onCompleted}
      />
    </div>
  );
}
