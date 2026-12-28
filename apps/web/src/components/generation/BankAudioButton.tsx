import { Button } from '../ui/button.js';
import type { BankAudioPlayer } from './useBankAudio.js';

export function BankAudioButton({ player, materialId, turns }: {
  player: BankAudioPlayer;
  materialId: string;
  turns: Array<{ speaker: string; text: string }> | null;
}) {
  const playing = player.playing === materialId;
  const loading = player.loading === materialId;
  const error = player.failure?.materialId === materialId ? player.failure.message : null;
  const label = loading ? '取消加载' : playing ? '停止播放' : '播放听力';
  return (
    <div className="space-y-2">
      <Button variant="outline" onClick={loading || playing ? player.stop : () => void player.play(materialId)}
        aria-label={label}>
        {label}
      </Button>
      {error && <p role="alert" className="text-xs text-ink-rose-600">{error}</p>}
      {turns && (
        <ol className="space-y-1 rounded-lg border border-line bg-surface p-3 text-sm leading-6 text-ink">
          {turns.map((turn, index) => (
            <li key={index}><span className="text-xs font-semibold text-ink-muted">{turn.speaker}</span> {turn.text}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
