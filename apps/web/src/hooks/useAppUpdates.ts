import { useEffect } from 'react';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { detectTauri } from '../platform/capabilities.js';
import {
  checkForAppUpdate, installAppUpdate, prepareAppUpdate, setInstallOnClose,
  type AvailableAppUpdate,
} from '../platform/app-updater.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';

const checkKey = ['desktop', 'update'] as const;
const taskKey = ['desktop', 'prepare-or-install'] as const;
const interval = 6 * 60 * 60 * 1000;
type Task = { version: string; action: 'prepare' | 'full' | 'install' };

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function describeUpdate(update: AvailableAppUpdate) {
  if (update.kind === 'cached') return '已验签，可直接安装';
  const size = update.bytes ? `，约 ${(update.bytes / 1048576).toFixed(1)} MB` : '';
  return (update.kind === 'delta' ? '增量更新' : '没有匹配的增量包，需下载完整包') + size;
}

export function useAppUpdates(background = false) {
  const client = useQueryClient();
  const automatic = usePreferencesStore(s => s.autoUpdate);
  const enabled = background && automatic && detectTauri();
  const check = useQuery({
    queryKey: checkKey,
    queryFn: checkForAppUpdate,
    enabled,
    staleTime: interval,
    refetchInterval: enabled ? interval : false,
    refetchOnWindowFocus: false,
    retry: false,
    networkMode: 'always',
  });
  const { mutate } = useMutation({
    mutationKey: taskKey,
    networkMode: 'always',
    retry: false,
    mutationFn: async ({ version, action }: Task) => {
      if (action === 'install') {
        await installAppUpdate(version);
        return;
      }
      return prepareAppUpdate(version, action === 'full');
    },
    onSuccess: ready => {
      if (!ready) return;
      client.setQueryData<AvailableAppUpdate | null>(checkKey, old =>
        old?.version === ready.version ? ready : old);
      toast(`LexDistill ${ready.version} 已准备好`, {
        description: usePreferencesStore.getState().autoUpdate ? '正常退出时安装。' : '可在设置中安装。',
      });
    },
    onError: error => toast.error('应用更新未完成', { description: message(error) }),
  });
  const tasks = useMutationState({
    filters: { mutationKey: taskKey },
    select: mutation => ({
      task: mutation.state.variables as Task,
      status: mutation.state.status,
      error: mutation.state.error,
    }),
  });
  const current = tasks.at(-1);
  const update = check.data;
  const busy = current?.status === 'pending' ? current.task.action : undefined;
  const error = check.error ?? (current?.task.version === update?.version ? current?.error : null);
  return { check, automatic, mutate, update, busy, error: error ? message(error) : null };
}

/** Only the application root schedules work. The header and settings subscribe to the same result. */
export function useAutomaticUpdates() {
  const { check, automatic, update, mutate } = useAppUpdates(true);
  useEffect(() => {
    if (!detectTauri()) return;
    void setInstallOnClose(automatic).catch(error => {
      toast.error('无法设置退出安装', { description: message(error) });
    });
  }, [automatic]);

  useEffect(() => {
    if (detectTauri() && automatic && check.isSuccess && update && update.kind !== 'cached') {
      mutate({ action: 'prepare', version: update.version });
    }
  }, [automatic, check.isSuccess, check.dataUpdatedAt, update, mutate]);
}
