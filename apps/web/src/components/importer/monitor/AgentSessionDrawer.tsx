import React, { useState } from 'react';
import { 
  X, 
  Bot, 
  Cpu, 
  Sparkles, 
  FileText, 
  BookOpen, 
  CheckCircle2, 
  AlertTriangle, 
  RotateCcw, 
  Clock, 
  Code2, 
  ListOrdered, 
  Layers,
  ArrowRight,
  Database
} from 'lucide-react';
import type { ImportEvent, ContentDirectoryNode } from '@lexdistill/document-model';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '../../ui/sheet.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/tabs.js';
import { Button } from '../../ui/button.js';
import { AgentSessionExtractedTab } from './AgentSessionExtractedTab.js';
import { Badge } from '../../ui/badge.js';
import { useSavedTextbookContent } from '../../../queries/textbook-import-monitor.js';
import type { WorkerStatusInfo } from './AgentWorkerCard.js';

interface AgentSessionDrawerProps {
  open: boolean;
  onClose: () => void;
  worker?: WorkerStatusInfo | null | undefined;
  events: ImportEvent[];
  directory: readonly ContentDirectoryNode[];
  userId: string;
  documentId?: string | undefined;
}

export function AgentSessionDrawer({
  open,
  onClose,
  worker,
  events,
  directory,
  userId,
  documentId,
}: AgentSessionDrawerProps) {
  // 智能默认 Tab：已入库的直接看成果，正在提炼的优先看实时会话思考流！
  const defaultTab = worker?.stage === 'saved' ? 'extracted' : 'activity';
  const [activeTab, setActiveTab] = useState<'extracted' | 'activity' | 'diagnostics'>(defaultTab);
  const [queryDatabase, setQueryDatabase] = useState(false);

  // 当切换 Worker 时自动调整最适合的展示 Tab
  React.useEffect(() => {
    if (worker) {
      setActiveTab(worker.stage === 'saved' ? 'extracted' : 'activity');
      setQueryDatabase(false);
    }
  }, [worker?.sessionId, worker?.nodeId, worker?.stage]);

  // 查询已保存结果（无条件调用 Hook，通过 enabled 参数安全控制）
  const savedQuery = useSavedTextbookContent(
    userId,
    documentId ?? '',
    worker?.nodeId ?? '',
    open && Boolean(worker) && Boolean(documentId) && Boolean(worker?.nodeId) && (worker?.stage === 'saved' || queryDatabase)
  );

  if (!worker) return null;

  // 过滤本 session 的相关事件
  const sessionEvents = events.filter(e => 
    (worker.sessionId && e.sessionId === worker.sessionId) || 
    (worker.nodeId && e.nodeId === worker.nodeId)
  );

  const errors = sessionEvents.filter(e => e.name === 'error' || e.name === 'failed' || e.name === 'rejected');
  const content = savedQuery.data?.content;
  const isFetchingDb = savedQuery.isFetching;

  return (
    <Sheet open={open} onOpenChange={isOpen => { if (!isOpen) onClose(); }}>
      <SheetContent side="right" className="w-full max-w-2xl p-0 flex flex-col h-full bg-surface-warm text-ink border-l border-line shadow-2xl">
        {/* 抽屉头部 */}
        <SheetHeader className="px-6 py-4.5 border-b border-line bg-paper-soft shrink-0">
          <div className="flex items-center justify-between pr-8">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-surface border border-line flex items-center justify-center font-mono font-bold text-accent-ink text-sm shadow-xs">
                #{worker.workerIndex}
              </div>
              <div>
                <SheetTitle className="font-serif text-base text-ink flex items-center gap-2">
                  <span>{worker.lessonTitle || '未分配具体章节'}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full font-sans font-medium border
                    ${worker.stage === 'saved' ? 'bg-status-success-wash text-status-success-fg border-status-success-line-soft' :
                      worker.stage === 'failed' ? 'bg-status-danger-wash text-status-danger-fg border-status-danger-line-soft' :
                      'bg-status-warn-wash text-status-warn-fg border-status-warn-line-soft'}`}>
                    {worker.stageText}
                  </span>
                </SheetTitle>
                <div className="flex items-center gap-2 text-xs text-ink-muted mt-0.5 font-mono">
                  <span>Session: {worker.sessionId ? worker.sessionId.slice(0, 16) : '等待分配'}</span>
                  {worker.threadId && <span>· Thread: {worker.threadId.slice(0, 12)}</span>}
                </div>
              </div>
            </div>
          </div>
        </SheetHeader>

        {/* 顶部标签页切换 */}
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as typeof activeTab)} className="flex-1 flex flex-col min-h-0">
          <div className="px-6 border-b border-line bg-surface shrink-0">
            <TabsList className="h-10 bg-transparent p-0 gap-6">
              <TabsTrigger 
                value="activity" 
                className="data-[state=active]:border-b-2 data-[state=active]:border-accent-ink data-[state=active]:text-accent-ink rounded-none px-1 text-xs gap-1.5 h-full"
              >
                <Sparkles className="w-3.5 h-3.5" />
                会话与思考流
                <span className="text-xs text-ink-muted ml-0.5">({sessionEvents.length})</span>
              </TabsTrigger>
              <TabsTrigger 
                value="extracted" 
                className="data-[state=active]:border-b-2 data-[state=active]:border-accent-ink data-[state=active]:text-accent-ink rounded-none px-1 text-xs gap-1.5 h-full"
              >
                <Database className="w-3.5 h-3.5" />
                提炼成果
                {content && (
                  <Badge variant="secondary" className="text-xs h-4 px-1.5 ml-1">
                    就绪
                  </Badge>
                )}
              </TabsTrigger>
              <TabsTrigger 
                value="diagnostics" 
                className="data-[state=active]:border-b-2 data-[state=active]:border-accent-ink data-[state=active]:text-accent-ink rounded-none px-1 text-xs gap-1.5 h-full"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                异常与重试
                {errors.length > 0 && (
                  <Badge variant="destructive" className="text-xs h-4 px-1.5 ml-1">
                    {errors.length}
                  </Badge>
                )}
              </TabsTrigger>
            </TabsList>
          </div>

          {/* Tab 1: 提炼成果预览 */}
          <TabsContent value="extracted" className="flex-1 overflow-auto p-6 space-y-6 m-0">
            <AgentSessionExtractedTab
              content={content}
              isFetchingDb={isFetchingDb}
              queryDatabase={queryDatabase}
              onQueryDatabase={() => setQueryDatabase(true)}
              onShowActivity={() => setActiveTab('activity')}
            />
          </TabsContent>


          {/* Tab 2: 会话流与时间线 */}
          <TabsContent value="activity" className="flex-1 overflow-auto p-6 space-y-3 m-0">
            {sessionEvents.length === 0 ? (
              <p className="text-xs text-ink-muted text-center py-8">暂无该会话的交互流数据</p>
            ) : (
              <div className="relative pl-6 space-y-4 before:absolute before:left-2 before:top-2 before:bottom-2 before:w-0.5 before:bg-line-soft">
                {sessionEvents.map((evt, idx) => (
                  <div key={evt.sequence ?? idx} className="relative group">
                    {/* 节点原点 */}
                    <div className="absolute -left-6 top-1 w-4 h-4 rounded-full border-2 border-surface bg-accent-ink flex items-center justify-center" />
                    
                    {/* 记录卡片 */}
                    <div className="rounded-xl border border-line-soft bg-surface p-3 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-medium text-accent-ink">
                          [{evt.category}] {evt.name}
                        </span>
                        <span className="text-xs text-ink-muted font-mono">
                          {new Date(evt.occurredAt).toLocaleTimeString()}
                        </span>
                      </div>

                      {/* 详细描述 */}
                      {evt.detail ? (
                        <pre className="mt-2 p-2 rounded-lg bg-paper-soft border border-line-soft/80 text-xs font-mono text-ink-muted overflow-x-auto max-h-40">
                          {typeof evt.detail === 'string' ? evt.detail : JSON.stringify(evt.detail, null, 2)}
                        </pre>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          {/* Tab 3: 异常与重试 */}
          <TabsContent value="diagnostics" className="flex-1 overflow-auto p-6 space-y-4 m-0">
            {errors.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-ink-muted">
                <CheckCircle2 className="w-8 h-8 text-status-success-dot mb-2" />
                <p className="text-xs font-medium text-ink">运行平稳，无异常阻断</p>
                <p className="text-xs text-ink-muted mt-0.5">本会话当前未检测到格式冲突或模型拒收记录</p>
              </div>
            ) : (
              <div className="space-y-3">
                {errors.map((err, i) => (
                  <div key={i} className="rounded-xl border border-status-rose-line bg-status-rose-wash-faint p-4 text-xs space-y-1.5">
                    <div className="flex items-center gap-1.5 font-semibold text-status-rose-fg">
                      <AlertTriangle className="w-4 h-4" />
                      <span>{err.name} 异常记录</span>
                    </div>
                    <p className="text-ink">
                      {typeof err.detail === 'object' && err.detail !== null && 'message' in err.detail
                        ? String((err.detail as Record<string, unknown>).message)
                        : JSON.stringify(err.detail ?? { category: err.category, nodeId: err.nodeId, sessionId: err.sessionId, attemptId: err.attemptId, callId: err.callId })}
                    </p>
                    <span className="text-xs text-ink-muted font-mono block">
                      时间: {new Date(err.occurredAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
