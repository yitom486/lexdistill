import { toast } from 'sonner';
import { sound } from '../../utils/audio.js';
import { describeUpdate, useAppUpdates } from '../../hooks/useAppUpdates.js';

export function useAppUpdateSignal(isDesktop: boolean) {
  const { check, busy, update, mutate, automatic } = useAppUpdates();
  const updateChecking = check.isFetching || Boolean(busy);

  const handleCheckForUpdate = async () => {
    if (!isDesktop || updateChecking) return;
    sound.playClick();
    const result = await check.refetch({ cancelRefetch: false });
    if (result.isError) {
      toast.error('检查更新失败', { description: String(result.error) });
      return;
    }
    const offer = result.data;
    if (!offer) {
      toast.success('当前已是最新版本');
      return;
    }
    const cached = offer.kind === 'cached';
    toast(`LexDistill ${offer.version} 已可用`, {
      description: describeUpdate(offer),
      action: automatic && !cached ? undefined : {
        label: cached ? '安装并重启' : '下载更新',
        onClick: () => mutate({ version: offer.version, action: cached ? 'install' : 'prepare' }),
      },
    });
  };

  return { updateChecking, updateAvailable: Boolean(update), handleCheckForUpdate };
}
