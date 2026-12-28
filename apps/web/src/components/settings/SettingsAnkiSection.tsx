import { Plug } from 'lucide-react';
import { useState } from 'react';
import { detectTauri } from '../../platform/capabilities.js';
import { Input } from '../ui/input.js';
import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';
import { sound } from '../../utils/audio.js';
import { useAnkiStatusQuery, useSaveAnkiSettingsMutation, usePushToAnkiMutation } from '../../queries/anki-queries.js';
import { Switch } from '../ui/switch.js';

interface SettingsAnkiSectionProps {
  isConnected: boolean;
  active: boolean;
  currentCard?: { id: string; front: string } | undefined;
}

/** Anki 推送（本机 AnkiConnect 桥接，默认关闭）：状态未知时开关禁用，不拿关闭冒充已知。 */
export function SettingsAnkiSection({ isConnected, active, currentCard }: SettingsAnkiSectionProps) {
  const ankiStatus = useAnkiStatusQuery(active);
  const saveAnkiSettings = useSaveAnkiSettingsMutation();
  const local = detectTauri();
  const available = local || isConnected;
  const [draft, setDraft] = useState<string>();
  const busy = saveAnkiSettings.isPending || ankiStatus.isFetching;
  const known = ankiStatus.isSuccess;
  const enabled = ankiStatus.data?.enabled ?? false;

  return (
    <div className="space-y-4 rounded-3xl border border-line bg-surface p-5 shadow-sm sm:p-6">
      <div className="flex items-center justify-between font-medium text-ink-mute">
        <div className="flex items-center gap-1.5">
          <Plug className="w-3.5 h-3.5 text-tone-amber-500" />
          <span>推送到 Anki</span>
        </div>
        {ankiStatus.isPending ? (
          <Badge variant="outline" className="border-line px-1.5 py-0 text-sm text-ink-ghost">
            读取中…
          </Badge>
        ) : ankiStatus.isError ? (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void ankiStatus.refetch()}>
            读取失败，点击重试
          </Button>
        ) : ankiStatus.data ? (
          <Badge
            variant="outline"
            className="border-line-amber-500o30 px-1.5 py-0 text-sm text-accent-ink"
          >
            {!enabled ? '未启用' : ankiStatus.data.connected
              ? `已连接 v${ankiStatus.data.ankiVersion ?? '?'}`
              : '本机 Anki 未连接'}
          </Badge>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2 rounded-xl border border-line-stone-200o80 bg-veil-stone-50o70 p-2.5 dark:border-tone-stone-800 dark:bg-veil-stone-900o50 transition-colors">
        <div className="min-w-0">
          <p className="text-sm leading-relaxed text-ink-ghost">
            把生词本卡片推送到本机 Anki（需打开 Anki + 安装 AnkiConnect 插件）。关闭时查词面板不显示推送入口。
          </p>
          <p className="mt-1 text-xs text-ink-ghost">
            {!known
              ? ankiStatus.isError
                ? '当前开关状态未知（读取失败），已禁用操作。'
                : '当前开关状态未知（读取中），已禁用操作。'
              : !available
                ? '离线时不可更改推送开关，需连接网关。'
                : enabled
                  ? '推送已开启。'
                  : '推送已关闭。'}
          </p>
        </div>
        <Switch
          aria-label="推送到 Anki 开关"
          checked={enabled}
          disabled={!available || busy || !known || draft !== undefined}
          onCheckedChange={(v) => {
            sound.playClick();
            saveAnkiSettings.mutate({ enabled: v });
          }}
        />
      </div>
      {local && (
        <div className="flex flex-wrap items-end gap-2">
          <Input label="AnkiConnect 地址" aria-label="AnkiConnect 地址" className="min-w-0 grow"
            value={draft ?? ankiStatus.data?.endpoint ?? ''} disabled={busy} placeholder="http://127.0.0.1:8765"
            onChange={value => {
              setDraft(value === ankiStatus.data?.endpoint ? undefined : value);
              saveAnkiSettings.reset();
            }} />
          <Button variant="outline" disabled={busy || draft === undefined}
            onClick={() => {
              if (draft !== undefined) saveAnkiSettings.mutate({ endpoint: draft }, { onSuccess: () => setDraft(undefined) });
            }}>保存地址</Button>
          {draft !== undefined && <Button variant="ghost" disabled={busy}
            onClick={() => { setDraft(undefined); saveAnkiSettings.reset(); }}>取消</Button>}
          {known && enabled && <Button variant="outline" disabled={busy || draft !== undefined}
            onClick={() => void ankiStatus.refetch()}>重新检测</Button>}
        </div>
      )}
      {saveAnkiSettings.isError && <p role="alert" className="text-sm text-ink">{saveAnkiSettings.error.message}</p>}
      {ankiStatus.isError && <p role="alert" className="text-sm text-ink">{ankiStatus.error.message}</p>}
      {currentCard && known && enabled && ankiStatus.data.connected && (
        <LocalAnkiPush key={currentCard.id} card={currentCard} disabled={busy || draft !== undefined} />
      )}
    </div>
  );
}

function LocalAnkiPush({ card, disabled }: { card: { id: string; front: string }; disabled: boolean }) {
  const push = usePushToAnkiMutation();
  return (
    <div className="space-y-2 text-sm text-ink">
      <p className="break-words">当前卡片「{card.front}」</p>
      <Button disabled={disabled || push.isPending || push.isSuccess}
        onClick={() => push.mutate({ cardId: card.id })}>
        {push.isPending ? '正在推送…' : '推送当前卡片（无音频）'}
      </Button>
      {push.isError && <p role="alert">{push.error.message}</p>}
      {push.isSuccess && <p role="status">已推送到 Anki「{push.data.deckName}」</p>}
    </div>
  );
}
