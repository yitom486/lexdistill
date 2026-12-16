import type { usePendingChapters } from '../../queries/textbook-import-monitor.js';
import { Button } from '../ui/button.js';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger, DialogClose } from '../ui/dialog.js';

export function PendingChapters({ query, abandon }: ReturnType<typeof usePendingChapters>) {
  if (query.isError) return (
    <div role="alert" className="flex items-center gap-2 text-sm">
      无法核对上次提取结果
      <Button variant="outline" onClick={() => void query.refetch()}>重新核对</Button>
    </div>
  );
  if (query.data?.active) return <p role="status">教材任务正在运行，请等待结束后再核对。</p>;
  if (!query.data?.requests.length) return null;
  return (
    <section aria-label="待确认的章节" className="space-y-3 rounded-xl border border-line bg-surface p-4 text-sm">
      <p>上次提取未收到最终回执，可能已计费。请先核对模型服务的使用记录。</p>
      {query.data.requests.map(item => (
        <div key={item.attemptId} className="flex flex-wrap items-center justify-between gap-2">
          <span>{item.title} · {new Date(item.updatedAt).toLocaleString()}</span>
          <Dialog onOpenChange={() => abandon.reset()}>
            <DialogTrigger render={<Button size="sm" variant="outline" />}>核对待确认请求</DialogTrigger>
            <DialogContent>
              <DialogTitle>放弃《{item.title}》的未决结果？</DialogTitle>
              <DialogDescription>已保存的学习内容会保留。此操作无法撤销模型服务的计费，也不会自动重发。之后手动提取可能重复计费。</DialogDescription>
              {abandon.error && <p role="alert">{abandon.error.message}</p>}
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>保留待确认</DialogClose>
                <Button variant="destructive" disabled={abandon.isPending} onClick={() => abandon.mutate(item)}>确认放弃本次结果</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      ))}
    </section>
  );
}
