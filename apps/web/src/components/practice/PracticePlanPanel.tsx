import React, { useState, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usesLocalReview } from '../../platform/local-review.js';
import { curriculumOptions } from '../../platform/curriculum.js';
import { localPracticeRuns, practiceRunsKey } from '../../platform/practice-plan.js';
import { generateId } from '@lexdistill/shared';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../ui/dialog.js';
import { toast } from 'sonner';
import { Plus, Pencil, Trash2, Play, Loader2, Sparkles, CopyPlus } from 'lucide-react';
import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';
import { BLOCK_KIND_LABELS } from './practice-plan-editor-options.js';
import { Switch } from '../ui/switch.js';
import { isTemplateDueOn, buildBalancedPracticeBlocks } from '@lexdistill/learning';
import { usePracticeTemplatesQuery, useDeletePracticeTemplateMutation, useStartPracticeRunMutation, useProposeTemplateMutation, useTogglePracticeTemplateMutation, useCopyPracticeTemplateMutation } from '../../queries/practice-plan.js';
import { PracticePlanEditor } from './PracticePlanEditor.js';
import { PracticeRunWorkbench } from './PracticeRunWorkbench.js';
import type { PracticePlanTemplate, PracticeBlockSpec } from '@lexdistill/protocol';

/** 本地日期 YYYY-MM-DD（排程到期判定用用户时区） */
function todayLocalDate(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** P5：练习计划面板。模板列表 + 新建/编辑/删除/开始今日运行；开始后进入运行工作台。 */

interface PracticePlanPanelProps {
  userId: string;
  language: 'en' | 'ja' | 'ko';
}

function ContinuePractice({ userId, language, open }: PracticePlanPanelProps & { open: (id: string) => void }) {
  const runs = useQuery({
    queryKey: practiceRunsKey(userId, language),
    queryFn: () => localPracticeRuns(language),
    ...curriculumOptions,
  });
  if (runs.isError) return <div role="alert">{runs.error.message}
    <Button variant="outline" size="sm" onClick={() => void runs.refetch()}>重新读取练习</Button>
  </div>;
  const active = runs.data?.filter(r => r.status === 'IN_PROGRESS');
  if (!active?.length) return null;
  return <div className="flex flex-wrap gap-2">
    {active.map(r => <Button key={r.id} size="sm" variant="outline" onClick={() => open(r.id)}>
      继续练习 · {new Date(r.startedAt).toLocaleString('zh-CN')}
      {r.templateRevision !== undefined && ` · 版本 ${r.templateRevision}`}
    </Button>)}
  </div>;
}

export function PracticePlanPanel({ userId, language }: PracticePlanPanelProps) {
  const query = usePracticeTemplatesQuery(userId, language);
  return <PracticeTemplateManager key={userId + language} userId={userId} language={language} query={query} />;
}

export function PracticeTemplateManager({ userId, language, query, onCreated }: PracticePlanPanelProps & {
  query: ReturnType<typeof usePracticeTemplatesQuery>;
  onCreated?: (id: string) => void;
}) {
  const offline = !!onCreated;
  const { data: templates = [], isLoading, isError, error, refetch } = query;
  const [deleting, setDeleting] = useState<PracticePlanTemplate | null>(null);
  const deleteMutation = useDeletePracticeTemplateMutation(userId, language);
  const startMutation = useStartPracticeRunMutation(userId);
  const proposeMutation = useProposeTemplateMutation(userId);
  const toggleMutation = useTogglePracticeTemplateMutation(userId, language);
  const copyMutation = useCopyPracticeTemplateMutation(userId, language);
  const busy = startMutation.isPending || copyMutation.isPending || deleteMutation.isPending || toggleMutation.isPending;
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<PracticePlanTemplate | null>(null);
  const [proposal, setProposal] = useState<{ suggestedName: string; blocks: PracticeBlockSpec[] } | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);

  // P6-1：今日到期模板置顶（稳定排序，其余保持原顺序）
  const sortedTemplates = useMemo(() => {
    const today = todayLocalDate();
    return [...templates].sort((a, b) => {
      const dueA = isTemplateDueOn(a, today) ? 0 : 1;
      const dueB = isTemplateDueOn(b, today) ? 0 : 1;
      return dueA - dueB;
    });
  }, [templates]);
  const isDueToday = (tpl: PracticePlanTemplate) => isTemplateDueOn(tpl, todayLocalDate());

  const openNew = () => {
    setEditing(null);
    setProposal(null);
    setEditorOpen(true);
  };
  const openEdit = (tpl: PracticePlanTemplate) => {
    setEditing(tpl);
    setProposal(null);
    setEditorOpen(true);
  };
  const handlePropose = () => proposeMutation.mutate(language, {
    onSuccess: draft => {
      setEditing(null);
      setProposal(draft);
      setEditorOpen(true);
      toast.success('已根据学情生成练习草案，确认后再保存');
    },
    onError: error => toast.error(error.message),
  });
  const handleDelete = async (tpl: PracticePlanTemplate) => {
    try {
      await deleteMutation.mutateAsync(tpl);
      setDeleting(null);
      toast.success('模板已删除');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const handleStart = async (tpl: PracticePlanTemplate) => {
    try {
      const prior = startMutation.isError ? startMutation.variables.request : null;
      const id = prior?.template?.id === tpl.id && prior.template.updatedAt === tpl.updatedAt
        ? prior.id : generateId('prun');
      const run = await startMutation.mutateAsync({ language, request: { id, template: tpl } });
      if (onCreated) onCreated(run.id);
      else setActiveRunId(run.id);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const handleToggle = async (tpl: PracticePlanTemplate, enabled: boolean) => {
    try {
      await toggleMutation.mutateAsync({ previous: tpl, enabled });
      toast.success(enabled ? '模板已启用' : '模板已停用');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const handleCopy = async (tpl: PracticePlanTemplate) => {
    try {
      const retry = copyMutation.isError && copyMutation.variables.previous.id === tpl.id
        && copyMutation.variables.previous.updatedAt === tpl.updatedAt;
      const id = retry ? copyMutation.variables.id : generateId('tpl');
      await copyMutation.mutateAsync({ previous: tpl, id });
      toast.success('已创建副本（默认停用），可编辑后启用');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (!offline && activeRunId) {
    return (
      <PracticeRunWorkbench
        runId={activeRunId}
        userId={userId}
        language={language}
        onCompleted={() => {
          // 完成后留在工作台复盘视图，由用户主动返回；不再直接卸载
          toast.success('练习已完成');
        }}
        onExit={() => setActiveRunId(null)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">我的练习计划</h3>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={() => {
            setEditing(null);
            setProposal({ suggestedName: `${language === 'en' ? '英语' : language === 'ja' ? '日语' : '韩语'}综合学习`, blocks: buildBalancedPracticeBlocks(language) });
            setEditorOpen(true);
          }}><Plus className="mr-1 h-3 w-3" />综合学习</Button>
          <Button size="sm" variant="outline" onClick={handlePropose} disabled={proposeMutation.isPending}>
            <Sparkles className="mr-1 h-3 w-3" />学习建议
          </Button>
          <Button size="sm" onClick={openNew}>
            <Plus className="mr-1 h-3 w-3" />新建
          </Button>
        </div>
      </div>

      {!offline && usesLocalReview(userId) && (
        <ContinuePractice userId={userId} language={language} open={setActiveRunId} />
      )}
      {startMutation.isError && <p role="alert">{startMutation.error.message}</p>}
      {copyMutation.isError && <p role="alert">{copyMutation.error.message}</p>}
      {toggleMutation.isError && <p role="alert">{toggleMutation.error.message}</p>}
      {isLoading && <div className="text-xs text-ink-slate-400">加载中…</div>}
      {isError && (
        <div className="rounded-md border border-line-rose-200 p-3 text-xs text-ink-rose-600">
          练习计划加载失败：{(error as Error).message}
          <Button size="sm" variant="outline" className="ml-2" onClick={() => refetch()}>重试</Button>
        </div>
      )}

      <div className="flex flex-col gap-2">
        {sortedTemplates.map((tpl) => (
          <div key={tpl.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-line-slate-200-slate-700 p-3">
            <div className="min-w-0 flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <Switch
                  checked={tpl.enabled}
                  onCheckedChange={(checked) => handleToggle(tpl, checked)}
                  disabled={busy}
                  aria-label={`${tpl.enabled ? '停用' : '启用'}模板 ${tpl.name}`}
                  title={tpl.enabled ? '点击停用该模板' : '点击启用该模板'}
                />
                <span className={tpl.enabled ? 'break-words text-sm font-medium' : 'break-words text-sm font-medium text-ink-slate-400'}>
                  {tpl.name}
                </span>
                <Badge variant="secondary">{tpl.enabled ? '已启用' : '已停用'}</Badge>
                {tpl.enabled && isDueToday(tpl) && (
                  <Badge variant="default" className="text-xs px-1.5 py-0">今日适用</Badge>
                )}
                <Badge variant="secondary">版本 {tpl.revision}</Badge>
              </div>
              <span className="text-xs text-ink-slate-500">
                {tpl.schedule?.kind === 'weekly' ? '每周' + tpl.schedule.weekdays.map(day => '日一二三四五六'[day]).join('、') : '每日'} ·{' '}
                {tpl.blocks.map((b) => `${b.title ?? BLOCK_KIND_LABELS[b.kind]}×${b.count}`).join(' · ')}
              </span>
            </div>
            <div className="flex shrink-0 gap-1">
              <Button size="sm" variant="ghost" onClick={() => openEdit(tpl)} title="编辑模板" disabled={busy} aria-label={`编辑模板 ${tpl.name}`}><Pencil className="h-3 w-3" /></Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => handleCopy(tpl)}
                disabled={busy}
                aria-label={`复制模板 ${tpl.name}`}
                title="复制模板"
              >
                <CopyPlus className="h-3 w-3" />
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { deleteMutation.reset(); setDeleting(tpl); }}
                disabled={busy} title="删除模板" aria-label={`删除模板 ${tpl.name}`}><Trash2 className="h-3 w-3" /></Button>
              <Button
                size="sm"
                onClick={() => handleStart(tpl)}
                disabled={busy || !tpl.enabled}
              >
                {startMutation.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Play className="mr-1 h-3 w-3" />}
                {offline ? '创建练习' : '开始'}
              </Button>
            </div>
          </div>
        ))}
        {templates.length === 0 && !isLoading && !isError && (
          <div className="rounded-md border border-dashed border-line-slate-300 p-6 text-center text-sm text-ink-slate-400">
            还没有练习计划，点击「新建」创建第一个
          </div>
        )}
      </div>

      {deleting && (
        <Dialog open onOpenChange={open => { if (!open && !deleteMutation.isPending) setDeleting(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>删除练习模板</DialogTitle>
              <DialogDescription>确认删除「{deleting.name}」？已开始的练习和历史作答会保留。</DialogDescription>
            </DialogHeader>
            {deleteMutation.isError && <p role="alert">{deleteMutation.error.message}</p>}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setDeleting(null)}>取消</Button>
              <Button disabled={busy} onClick={() => handleDelete(deleting)}>确认删除</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {editorOpen && <PracticePlanEditor
        isOpen={editorOpen}
        onClose={() => setEditorOpen(false)}
        userId={userId}
        language={language}
        template={editing}
        proposal={proposal}
      />}
    </div>
  );
}
