import type { AssessmentModelStatus } from '@lexdistill/protocol';
import { Button } from '../ui/button.js';

const labels = {
  running: '请求仍在处理中，请稍后核对。',
  cancelled: '已取消，未采用本次结果。',
  completed: '已完成。请核对本机记录，系统不会自动重发。',
  unconfirmed: '引擎未确认停止，本机没有采用结果。请先检查运行状态。',
  failed: '请求失败，未写入本次结果。',
};

interface Props {
  task: { isPending: boolean; isError: boolean; error: Error | null };
  status: { isPending: boolean; isError: boolean; data: AssessmentModelStatus | undefined };
  check: (cancel: boolean) => void;
  stopLabel: string;
}

export function ModelTaskStatus({ task, status, check, stopLabel }: Props) {
  if (task.isPending) return <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
    <span role="status">{status.isPending ? '等待停止和释放确认…' : '模型处理中…'}</span>
    <Button size="sm" variant="outline" disabled={status.isPending} onClick={() => check(true)}>{stopLabel}</Button>
    {status.isError && <p role="alert">停止尚未确认，请重试。</p>}
  </div>;
  if (!task.isError) return null;
  if (status.data?.status === 'cancelled') {
    return <p role="status" className="text-sm text-ink-muted">{labels.cancelled}</p>;
  }
  return <div role="alert" className="space-y-1 text-sm text-destructive">
    <p>{status.data ? labels[status.data.status] : task.error?.message}</p>
    {status.isError && <p>状态未确认。请检查网络与本机记录。</p>}
    <Button size="sm" variant="outline" disabled={status.isPending} onClick={() => check(false)}>核对请求</Button>
  </div>;
}
