import React from 'react';
import { toast } from 'sonner';
import { sound } from '../../utils/audio.js';
import { checkForAppUpdate, logUpdaterFailure } from '../../platform/app-updater.js';

/** 应用更新信号：桌面端挂载时静默预检一次，有新版只点亮金色微标。 */
export function useAppUpdateSignal(isDesktop: boolean) {
  const [updateChecking, setUpdateChecking] = React.useState(false);
  const [updateAvailable, setUpdateAvailable] = React.useState(false);

  React.useEffect(() => {
    if (!isDesktop) return;
    let active = true;
    void checkForAppUpdate()
      .then((update) => {
        if (active && update) setUpdateAvailable(true);
      })
      .catch((error) => {
        logUpdaterFailure(error);
      });
    return () => {
      active = false;
    };
  }, [isDesktop]);

  const handleCheckForUpdate = async () => {
    if (updateChecking) return;
    sound.playClick();
    setUpdateChecking(true);
    try {
      const update = await checkForAppUpdate();
      if (!update) {
        setUpdateAvailable(false);
        toast.success('当前已是最新版本');
        return;
      }
      setUpdateAvailable(true);
      toast(`LexDistill ${update.version} 已可用`, {
        description: update.notes || '包含稳定性改进与学习体验优化。',
        duration: 12_000,
        action: {
          label: '立即更新',
          onClick: () => {
            void update.install().catch((error) => {
              logUpdaterFailure(error);
              toast.error('更新安装失败，当前版本仍可继续使用。');
            });
          },
        },
      });
    } catch (error) {
      logUpdaterFailure(error);
      toast.error('暂时无法检查更新，请稍后再试。');
    } finally {
      setUpdateChecking(false);
    }
  };

  return { updateChecking, updateAvailable, handleCheckForUpdate };
}
