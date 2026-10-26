import { Clock, BookOpen, ListOrdered, Code2, Sparkles } from 'lucide-react';
import type { LessonContent } from '@lexdistill/document-model';
import { Button } from '../../ui/button.js';

interface AgentSessionExtractedTabProps {
  content: LessonContent | null | undefined;
  isFetchingDb: boolean;
  queryDatabase: boolean;
  onQueryDatabase: () => void;
  onShowActivity: () => void;
}

export function AgentSessionExtractedTab({
  content,
  isFetchingDb,
  queryDatabase,
  onQueryDatabase,
  onShowActivity,
}: AgentSessionExtractedTabProps) {
  return (
    <div className="space-y-6">
      {isFetchingDb ? (
        <div className="flex flex-col items-center justify-center py-12 text-ink-muted">
          <Clock className="w-6 h-6 animate-spin text-accent-ink mb-2" />
          <p className="text-xs">正在读取数据库成果…</p>
        </div>
      ) : content ? (
        <div className="space-y-6">
          {/* 成果总览 */}
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl border border-line-soft bg-surface p-3 text-center">
              <span className="text-xs text-ink-muted">提取生词</span>
              <div className="text-xl font-bold font-mono text-ink mt-0.5">
                {content.vocabularies.length}
              </div>
            </div>
            <div className="rounded-xl border border-line-soft bg-surface p-3 text-center">
              <span className="text-xs text-ink-muted">知识语法</span>
              <div className="text-xl font-bold font-mono text-ink mt-0.5">
                {content.knowledgePoints.length}
              </div>
            </div>
            <div className="rounded-xl border border-line-soft bg-surface p-3 text-center">
              <span className="text-xs text-ink-muted">练习题目</span>
              <div className="text-xl font-bold font-mono text-ink mt-0.5">
                {content.exercises.length}
              </div>
            </div>
          </div>

          {/* 生词列表预览 */}
          {content.vocabularies.length > 0 && (
            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-ink-muted uppercase tracking-wider flex items-center gap-1.5">
                <ListOrdered className="w-3.5 h-3.5 text-accent-ink" />
                核心生词表
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-auto p-1">
                {content.vocabularies.map((v, i) => (
                  <div key={v.id ?? i} className="rounded-xl border border-line-soft bg-surface p-2.5 text-xs flex flex-col justify-between">
                    <div className="flex items-baseline justify-between gap-1 mb-1">
                      <span className="font-semibold text-sm text-ink">{v.surface}</span>
                      {v.reading && <span className="text-ink-muted font-mono">[{v.reading}]</span>}
                    </div>
                    <p className="text-ink-muted line-clamp-1">{v.gloss || v.aiExplanation || '无详细释义'}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 知识点与语法预览 */}
          {content.knowledgePoints.length > 0 && (
            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-ink-muted uppercase tracking-wider flex items-center gap-1.5">
                <Code2 className="w-3.5 h-3.5 text-accent-ink" />
                语法表达与知识点
              </h4>
              <div className="space-y-2 max-h-64 overflow-auto p-1">
                {content.knowledgePoints.map((g, i) => (
                  <div key={g.id ?? i} className="rounded-xl border border-line-soft bg-surface p-3 text-xs space-y-1">
                    <div className="font-semibold text-accent-ink text-sm">{g.title}</div>
                    <p className="text-ink">{g.textbookExplanation || g.aiExplanation || '原书知识点'}</p>
                    {g.examples?.[0] && (
                      <div className="mt-1.5 pl-2.5 border-l-2 border-line text-ink-muted font-serif">
                        <div>{g.examples[0].text}</div>
                        {g.examples[0].translation && (
                          <div className="text-xs">{g.examples[0].translation}</div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center py-16 text-center text-ink-muted">
          <BookOpen className="w-10 h-10 stroke-1 text-ink-stone-400 mb-3" />
          <h4 className="font-serif text-sm font-semibold text-ink">本课成果正在提炼中</h4>
          <p className="text-xs text-ink-muted mt-1 max-w-sm">
            该章节目前正在由 Agent 进行深度阅读与结构化提炼，尚未写入 SQLite 数据库。
          </p>
          <div className="flex items-center gap-2 mt-4">
            <Button
              size="sm"
              className="text-xs gap-1.5"
              onClick={onShowActivity}
            >
              <Sparkles className="w-3.5 h-3.5" />
              查看该会话实时思考与提炼日志
            </Button>
            {!queryDatabase && (
              <Button
                variant="outline"
                size="sm"
                className="text-xs"
                onClick={onQueryDatabase}
              >
                检测数据库
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
