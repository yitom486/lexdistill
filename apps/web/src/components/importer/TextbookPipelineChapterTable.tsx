import type { TextbookPipelineJobSnapshot } from '@lexdistill/protocol';
import { BookOpen, CheckCircle2, AlertCircle, Sparkles, ArrowRight } from 'lucide-react';
import { Button } from '../ui/button.js';
import { stageLabels } from './usePipelineProgress.js';
import type { WorkerStatusInfo } from './monitor/AgentWorkerCard.js';

interface TextbookPipelineChapterTableProps {
  job: TextbookPipelineJobSnapshot;
  tasks: Array<{ lessonId: string; title: string; startPage: number | null; endPage?: number | null; status: string }>;
  workers: WorkerStatusInfo[];
  onSelectWorker: (worker: WorkerStatusInfo) => void;
}

export function TextbookPipelineChapterTable({
  job,
  tasks,
  workers,
  onSelectWorker,
}: TextbookPipelineChapterTableProps) {
  return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="font-serif text-sm font-semibold text-ink flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-accent-ink" />
              全书章节提炼状态列表
            </h4>
            <span className="text-xs text-ink-muted">
              共 {tasks.length} 章节，点击右侧可追溯该章节的处理记录
            </span>
          </div>

          <div className="rounded-xl border border-line-soft overflow-hidden bg-paper-soft/50">
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface border-b border-line-soft text-ink-muted font-medium sticky top-0">
                  <tr>
                    <th className="p-3">章节名称</th>
                    <th className="p-3">页码范围</th>
                    <th className="p-3">提炼状态</th>
                    <th className="p-3">尝试轮次</th>
                    <th className="p-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {tasks.map((slot) => {
                    const failure = job.failedLessons.find((item) => item.lessonId === slot.lessonId);
                    const activity = job.lessonActivities?.[slot.lessonId];
                    const stageKey = job.lessonStages?.[slot.lessonId];
                    const isReady = slot.status === 'ready';

                    return (
                      <tr key={slot.lessonId} className="hover:bg-surface/60 transition-colors">
                        <td className="p-3 font-medium text-ink">
                          {slot.title}
                        </td>
                        <td className="p-3 font-mono text-ink-muted">
                          P{slot.startPage}{slot.endPage ? `–P${slot.endPage}` : ''}
                        </td>
                        <td className="p-3">
                          {isReady ? (
                            <span className="inline-flex items-center gap-1 text-status-success-fg font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" /> 已入库
                            </span>
                          ) : failure ? (
                            <span className="inline-flex items-center gap-1 text-status-rose-fg font-medium" title={failure.error}>
                              <AlertCircle className="w-3.5 h-3.5" /> 异常 ({failure.error.slice(0, 12)}…)
                            </span>
                          ) : stageKey ? (
                            <span className="inline-flex items-center gap-1 text-status-warn-fg font-medium">
                              <Sparkles className="w-3.5 h-3.5 animate-pulse motion-reduce:animate-none" />
                              {stageLabels[stageKey] ?? stageKey}
                            </span>
                          ) : (
                            <span className="text-ink-muted">等待会话分配</span>
                          )}
                        </td>
                        <td className="p-3 font-mono text-ink-muted">
                          {activity ? `第 ${activity.attempt} 次` : '-'}
                        </td>
                        <td className="p-3 text-right">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs text-accent-ink"
                            onClick={() => {
                              // 构造该章节的临时 Worker 视图展示
                              const matchWorker = workers.find(w => w.nodeId === slot.lessonId);
                              onSelectWorker(matchWorker ?? {
                                workerIndex: 0,
                                sessionId: '',
                                stage: isReady ? 'saved' : failure ? 'failed' : 'thinking',
                                stageText: isReady ? '已入库' : failure ? '异常' : '处理中',
                                attemptCount: activity?.attempt ?? 1,
                                ...(slot.lessonId ? { nodeId: slot.lessonId } : {}),
                                ...(slot.title ? { lessonTitle: slot.title } : {}),
                              });
                            }}
                          >
                            查看会话详情
                            <ArrowRight className="w-3 h-3 ml-1" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
  );
}
