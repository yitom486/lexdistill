import { useAudioInputStore } from '../../stores/useAudioInputStore.js';
import { useInputDevices } from '../../hooks/useInputDevices.js';

export function InputDeviceLabel() {
  const id = useAudioInputStore(s => s.preferredDeviceId);
  const { devices, devicesReady, devicesError } = useInputDevices(!!id);
  const name = devices.find(device => device.deviceId === id)?.label;
  const label = !id ? '系统默认麦克风'
    : !devicesReady ? '正在读取指定麦克风…'
    : devicesError || !name ? '指定麦克风（暂未识别名称）' : name;
  return <span className="block break-words text-xs text-ink-mute">输入设备 · {label}</span>;
}
