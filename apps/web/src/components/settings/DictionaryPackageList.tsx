import { Download, LoaderCircle } from 'lucide-react';
import { detectTauri } from '../../platform/capabilities.js';
import { toast } from 'sonner';
import { Button } from '../ui/button.js';
import { sound } from '../../utils/audio.js';
import {
  useDictionaryPackagesQuery,
  useInstallDictionaryPackageMutation,
  useUpdateDictionaryPackageMutation,
} from '../../queries/dictionary-queries.js';

export function dictionaryLangLabel(language: string): string {
  return language === 'ja' ? '日语' : language === 'ko' ? '韩语' : '英语';
}

type Props = { active: boolean; isConnected: boolean; hideInstall?: boolean };

export function DictionaryPackageList({ active, isConnected }: Props) {
  const query = useDictionaryPackagesQuery(active);
  const install = useInstallDictionaryPackageMutation();
  const update = useUpdateDictionaryPackageMutation();
  const canEdit = isConnected || detectTauri();
  const busy = query.isError || query.isFetching || install.isPending || update.isPending;
  const packages = query.data?.packages ?? [];

  if (query.isPending) return <p role="status">正在读取词典包状态…</p>;
  if (!query.isError && !packages.length) return <p>暂无可安装词典包。</p>;
  return (
    <div className="space-y-2 text-sm">
      {install.isError && <p role="alert">{install.error.message}</p>}
      {update.isError && <p role="alert">{update.error.message}</p>}
      {query.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
          <p>{query.data ? '词典包状态可能不是最新，请重新读取。' : '词典包状态读取失败，请重试。'}</p>
          <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
            重新读取
          </Button>
        </div>
      )}
      {packages.map(pkg => (
        <div key={pkg.id} className="rounded-xl border border-line bg-surface p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink-soft">{dictionaryLangLabel(pkg.language)} · {pkg.provider}</p>
              <p className="mt-1 text-ink-muted">
                {pkg.installed
                  ? `已安装 · ${pkg.entryCount.toLocaleString()} 条 · 优先级 ${pkg.priority}`
                  : pkg.installerReady ? '未安装，点击安装后下载到本机。' : '暂无可用安装器。'}
              </p>
            </div>
            {pkg.installed ? (
              <div className="flex shrink-0 gap-1">
                <Button
                  size="sm" variant="ghost" aria-label="优先查词排序"
                  disabled={!canEdit || busy || pkg.priority >= 999}
                  title={!canEdit ? '离线时不可调整，需连接网关' : pkg.priority >= 999 ? '已达最高优先级' : '优先查词排序'}
                  onClick={() => {
                    if (isConnected) sound.playClick();
                    update.mutate({ id: pkg.id, expected: { enabled: pkg.enabled, priority: pkg.priority }, priority: pkg.priority + 1 });
                  }}
                >
                  ↑
                </Button>
                <Button
                  size="sm" variant="ghost" disabled={!canEdit || busy}
                  title={!canEdit ? '离线时不可调整，需连接网关' : pkg.enabled ? '点击禁用' : '点击启用'}
                  onClick={() => {
                    if (isConnected) sound.playClick();
                    update.mutate({ id: pkg.id, expected: { enabled: pkg.enabled, priority: pkg.priority }, enabled: !pkg.enabled });
                  }}
                >
                  {pkg.enabled ? '已启用' : '已禁用'}
                </Button>
              </div>
            ) : (
              <Button
                size="sm" disabled={!canEdit || busy || !pkg.installerReady}
                title={!canEdit ? '离线时不可安装，需连接网关' : undefined}
                onClick={() => {
                  if (isConnected) sound.playClick();
                  if (!isConnected) return install.mutate(pkg.id);
                  install.mutate(pkg.id, {
                    onSuccess: () => toast.success(`${pkg.provider} 已安装`),
                    onError: error => toast.error(error.message),
                  });
                }}
              >
                {install.isPending && install.variables === pkg.id
                  ? <LoaderCircle className="size-3 animate-spin" />
                  : <Download className="size-3" />}
                安装
              </Button>
            )}
          </div>
          <p className="mt-1 text-xs text-ink-muted">{pkg.licenseName} · 已保留来源与署名</p>
        </div>
      ))}
    </div>
  );
}
