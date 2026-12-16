import type { PitchEvalResult } from './usePitchRecorder.js';

export function PitchEvalScorecard({ result }: { result: PitchEvalResult }) {
  return (
    <div className="surface-card rounded-xl p-4 space-y-3 text-xs" role="status" aria-label="音高对照">
      <p className="font-semibold text-ink">音高对照</p>
      <p className="text-ink-muted">按发声时段等分，显示各段基频中位数。分段未经音节对齐，仅供跟读参考。</p>
      <table className="w-full text-left tabular-nums">
        <thead className="text-ink-muted">
          <tr><th>采样时间（秒）</th><th>目标</th>{result.previous && <th>上次</th>}<th>本次</th></tr>
        </thead>
        <tbody>
          {result.segments.map((item, i) => (
            <tr key={i} className="border-t border-line-hairline">
              <td className="py-2">{item.startSec.toFixed(2)}–{item.endSec.toFixed(2)}</td>
              <td>{item.expected === 'H' ? '高' : '低'}</td>
              {result.previous && <td>{result.previous[i]?.hz} Hz</td>}
              <td>{item.hz} Hz</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-ink-muted">可再录一次对照。这里不评判音素、流畅度或整体发音。</p>
    </div>
  );
}
