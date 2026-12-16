import { RefreshCw } from 'lucide-react';
import { Button } from '../ui/button.js';
import { Switch } from '../ui/switch.js';
import { describeUpdate, useAppUpdates } from '../../hooks/useAppUpdates.js';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';

export function SettingsAppUpdateCard() {
  const { automatic, check, update, busy, error, mutate } = useAppUpdates();
  const setAutomatic = usePreferencesStore(s => s.setAutoUpdate);
  const cached = update?.kind === 'cached';
  const pending = check.isFetching || Boolean(busy);
  return (
    <div className="space-y-2 rounded-xl border border-line-hairline bg-surface-coal p-3 text-sm text-ink-mute">
      <label className="flex items-center justify-between gap-2 font-medium">
        自动更新
        <Switch checked={automatic} onCheckedChange={setAutomatic} aria-label="自动更新" />
      </label>
      <p className="leading-relaxed text-ink-ghost">
        {automatic
          ? '启动时及每 6 小时检查，优先下载增量包。没有匹配的基础包时下载完整包，正常退出时安装。'
          : '仅手动检查和安装。已下载的更新会保留。'}
      </p>
      {update && (
        <p>LexDistill {update.version} · {describeUpdate(update)}</p>
      )}
      {busy && <p role="status">{busy === 'install' ? '正在安装…' : '正在下载并验证更新…'}</p>}
      {error && <p role="alert">{error}</p>}
      {!error && !pending && update === null && <p role="status">当前已是最新版本</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending}
          onClick={() => void check.refetch({ cancelRefetch: false })}>
          <RefreshCw className={check.isFetching ? 'h-3 w-3 animate-spin' : 'h-3 w-3'} />
          {check.isFetching ? '正在检查…' : '检查更新'}
        </Button>
        {update && (
          <Button type="button" size="sm" disabled={pending}
            onClick={() => mutate({ version: update.version, action: cached ? 'install' : 'prepare' })}>
            {cached ? '安装并重启' : '下载更新'}
          </Button>
        )}
        {update?.kind === 'delta' && error && (
          <Button type="button" size="sm" variant="outline" disabled={pending}
            onClick={() => mutate({ version: update.version, action: 'full' })}>
            改用完整包
          </Button>
        )}
      </div>
    </div>
  );
}
