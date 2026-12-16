import { useCallback, useEffect, useRef, useState } from 'react';

/** 只枚举设备，不请求音频权限。设置页和录音前提示共用。 */
export function useInputDevices(enabled = true) {
  const mounted = useRef(true);
  const enumerationEpoch = useRef(0);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [devicesReady, setDevicesReady] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const refreshDevices = useCallback(async () => {
    const epoch = ++enumerationEpoch.current;
    const current = () => mounted.current && epoch === enumerationEpoch.current;
    if (!navigator.mediaDevices?.enumerateDevices) {
      if (current()) {
        setDevicesReady(true);
        setDevicesError('当前环境不支持设备枚举。');
      }
      return;
    }
    if (current()) setDevicesReady(false);
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      if (current()) {
        setDevices(all.filter((d) => d.kind === 'audioinput'));
        setDevicesError(null);
      }
    } catch {
      if (current()) setDevicesError('设备枚举失败，请点击“刷新设备”重试。');
    } finally {
      if (current()) setDevicesReady(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    mounted.current = true;
    void refreshDevices();
    const media = navigator.mediaDevices;
    const handleChange = () => void refreshDevices();
    media?.addEventListener?.('devicechange', handleChange);
    return () => {
      mounted.current = false;
      enumerationEpoch.current++;
      media?.removeEventListener?.('devicechange', handleChange);
    };
  }, [refreshDevices, enabled]);

  return { devices, devicesReady, devicesError, refreshDevices };
}
