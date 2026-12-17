import { Mic, MicOff, RefreshCw, Volume2, AlertCircle, CheckCircle2 } from 'lucide-react';
import { Button } from '../ui/button.js';
import { Progress } from '../ui/progress.js';
import { Badge } from '../ui/badge.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select.js';
import { MIC_TEST_SECONDS, useMicrophoneTester } from '../../hooks/useMicrophoneTester.js';

export function AudioInputSettings() {
  const {
    devices,
    devicesReady,
    devicesError,
    selectedDeviceId,
    setSelectedDeviceId,
    permissionState,
    isTesting,
    inputLevel,
    errorMessage,
    startTest,
    stopTest,
    refreshDevices,
  } = useMicrophoneTester();

  return (
    <section id="settings-audio-input" className="mt-8 rounded-3xl border border-line bg-surface p-5 shadow-sm sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold text-ink">语音输入</h2>
          <p className="mt-1 text-sm text-ink-mute">
            选择跟读与助教录音使用的麦克风。音量测试只在本机进行，{MIC_TEST_SECONDS} 秒后自动停止。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {permissionState === 'granted' && (
            <Badge variant="emerald" className="gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" />
              麦克风权限已允许
            </Badge>
          )}
          {permissionState === 'requesting' && (
            <Badge variant="outline" className="gap-1 text-ink-mute">
              正在请求权限…
            </Badge>
          )}
          {permissionState === 'idle' && (
            <Badge variant="outline" className="gap-1 text-ink-mute">
              尚未检测权限
            </Badge>
          )}
          {permissionState === 'denied' && (
            <Badge variant="destructive" className="gap-1">
              <AlertCircle className="h-3.5 w-3.5" />
              权限受限
            </Badge>
          )}
          {permissionState === 'unsupported' && (
            <Badge variant="outline" className="gap-1 text-ink-mute">
              设备不支持
            </Badge>
          )}
        </div>
      </div>

      <div className="mt-7 grid gap-6 md:grid-cols-[minmax(0,1fr)_auto]">
        {/* 麦克风设备选择 */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <label className="text-base font-semibold text-ink">输入设备 (麦克风)</label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs text-ink-mute hover:text-ink"
              onClick={() => void refreshDevices()}
              title="重新检测麦克风硬件"
            >
              <RefreshCw className="h-3 w-3" />
              刷新设备
            </Button>
          </div>

          <Select
            value={selectedDeviceId || '__default'}
            onValueChange={(val) => {
              stopTest();
              setSelectedDeviceId(val === '__default' || !val ? '' : val);
            }}
          >
            <SelectTrigger className="min-h-12 w-full text-base" aria-label="输入设备">
              <SelectValue placeholder="系统默认麦克风">
                {selectedDeviceId
                  ? (devices.find((d) => d.deviceId === selectedDeviceId)?.label ||
                    '上次选择的设备（待识别）')
                  : '系统默认麦克风'}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__default">系统默认麦克风</SelectItem>
              {devices.map((device, index) => (
                <SelectItem key={device.deviceId || index} value={device.deviceId}>
                  {device.label || `音频输入设备 ${index + 1}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="mt-2 text-xs text-ink-mute">
            {!devicesReady
              ? '正在枚举麦克风设备…'
              : devicesError
                ? `${devicesError}${devices.length ? ' 列表保留上次识别的设备。' : ''}`
              : devices.length > 0
                ? `已检测到 ${devices.length} 个拾音设备；未点击测试前部分系统可能隐去设备详细名称。`
                : permissionState === 'denied'
                  ? '未发现可用麦克风，权限已被拒绝，请在系统设置中允许后点刷新设备。'
                  : '未发现麦克风设备；若已连接请点击“刷新设备”，或点击测试以授予权限。'}
          </p>
        </div>

        {/* 麦克风测试触发按钮 */}
        <div className="flex items-end">
          <Button
            type="button"
            variant={isTesting ? 'default' : 'outline'}
            className="min-h-12 gap-2 px-6 text-base"
            disabled={permissionState === 'unsupported'}
            onClick={() => {
              if (isTesting || permissionState === 'requesting') {
                stopTest();
              } else {
                void startTest();
              }
            }}
          >
            {isTesting ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            {permissionState === 'requesting' ? '取消等待授权' : isTesting ? '停止测试' : '测试麦克风'}
          </Button>
        </div>
      </div>

      {/* 数字采样峰值 */}
      <div className="mt-6 rounded-2xl border border-line bg-surface-soft p-4 sm:p-5">
        <div className="flex items-center justify-between text-sm font-medium text-ink">
          <span className="flex items-center gap-2">
            <Volume2 className={`h-4 w-4 ${isTesting ? 'text-tone-emerald-600' : 'text-ink-mute'}`} />
            麦克风输入峰值
          </span>
          <span className="font-mono text-xs text-ink-mute">
            {isTesting ? `${inputLevel}%` : '未开启测试'}
          </span>
        </div>

        <Progress
          role="meter"
          aria-label="麦克风输入峰值"
          aria-valuetext={isTesting ? `${inputLevel}%` : '未开启测试'}
          value={isTesting ? inputLevel : 0}
          className="mt-3 h-3 bg-veil-stone-200o60-stone-800"
          indicatorClassName={`duration-[var(--motion-vu-level-duration)] ${inputLevel >= 100 ? 'bg-tone-amber-600' : 'bg-action'}`}
        />

        <div className="mt-3 flex items-center justify-between text-xs text-ink-ghost">
          <span>静音 (0%)</span>
          <span>说话时观察变化，持续满幅时请降低输入音量</span>
          <span>满幅 (100%)</span>
        </div>
      </div>

      {errorMessage && (
        <div role="alert" className="mt-4 flex items-center gap-2 rounded-xl bg-wash-rose-500o10 p-3 text-xs text-ink-rose-900 dark:text-ink-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}
    </section>
  );
}
