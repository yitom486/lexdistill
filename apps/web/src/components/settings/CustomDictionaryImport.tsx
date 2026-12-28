import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '../ui/button.js';
import { detectTauri } from '../../platform/capabilities.js';
import { tauriInvoke } from '../../platform/tauri-capabilities.js';
import { useInstallCustomDictionaryMutation } from '../../queries/dictionary-queries.js';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { dictionaryLangLabel } from './DictionaryPackageList.js';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '../ui/select.js';

export function CustomDictionaryImport({ initialLanguage, isConnected }: {
  initialLanguage: TrackLanguage; isConnected: boolean;
}) {
  const desktop = detectTauri();
  const install = useInstallCustomDictionaryMutation();
  const [confirmed, setConfirmed] = useState(false);
  const [language, setLanguage] = useState(initialLanguage);
  const [picking, setPicking] = useState(false);
  const [pickerError, setPickerError] = useState('');
  const busy = picking || install.isPending;

  async function pick() {
    if (busy || !confirmed) return;
    setPicking(true);
    setPickerError('');
    install.reset();
    try {
      const path = await tauriInvoke('platform_pick_file', { filterName: 'Yomitan ZIP', extensions: ['zip'] });
      if (path === null) return;
      if (typeof path !== 'string' || !path.trim()) throw new Error();
      install.mutate({ filePath: path, language });
    } catch {
      setPickerError('未能读取所选文件，请重新选择本机 ZIP。');
    } finally {
      setPicking(false);
    }
  }

  return (
    <div className="rounded-xl border border-dashed border-line-stone-300o80 p-2.5 dark:border-tone-stone-700 transition-colors">
      <p className="text-sm font-medium text-ink-mute">
        自备 Yomitan 词典包（bank v3 .zip）
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        {desktop ? <Button type="button" size="sm" disabled={!confirmed || busy}
          onClick={() => void pick()} aria-label="选择自备词典 zip 安装">
          <Download className="h-3 w-3" />{busy ? '安装中…' : '选择 zip 安装'}
        </Button> : <label className="relative inline-flex cursor-pointer items-center gap-1 rounded-lg bg-tone-amber-600 px-2 py-1 text-sm font-semibold text-tone-white hover:bg-tone-amber-700 focus-within:ring-2 focus-within:ring-focus-ring has-[:disabled]:opacity-50">
          <Download className="h-3 w-3" />
          {busy ? '安装中…' : '选择 zip 安装'}
          <input
            type="file"
            accept=".zip"
            aria-label="选择自备词典 zip 安装"
            title={!isConnected ? '离线时不可安装，需连接网关' : undefined}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            disabled={!isConnected || busy}
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file || !isConnected || busy) return;
              install.reset();
              if (!confirmed) {
                setPickerError('请先勾选许可证确认，再安装自备词典。');
                return;
              }
              setPickerError('');
              install.mutate({ file, language });
            }}
          />
        </label>}
        <Select
          disabled={busy}
          value={language}
          onValueChange={(v) => {
            if (v === 'ja' || v === 'en' || v === 'ko') setLanguage(v);
          }}
        >
          <SelectTrigger className="h-7 w-20 text-sm" aria-label="自备词典语种">
            <SelectValue>{dictionaryLangLabel(language)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ja">日语</SelectItem>
            <SelectItem value="en">英语</SelectItem>
            <SelectItem value="ko">韩语</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <label className="mt-1.5 flex cursor-pointer items-start gap-1.5 text-sm leading-relaxed text-ink-stone-500">
        <input
          type="checkbox"
          disabled={busy}
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          className="mt-0.5"
        />
        <span>我确认有权使用该词典并接受其许可证（标注为“未验证”）。</span>
      </label>
      {(pickerError || install.error) && <p role="alert" className="text-sm text-ink">{pickerError || install.error?.message}</p>}
      {install.isSuccess && <p role="status" className="text-sm text-ink">
        已安装 {install.data.provider}（{install.data.entryCount?.toLocaleString()} 条，许可证未验证）
      </p>}
    </div>
  );
}
