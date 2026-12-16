/** 本地跟读信号分析。模板只说明目标高低，未经教师标注校验，不生成发音成绩。 */
export interface PitchContourPoint {
  timeSec: number;
  /** 基频 Hz；null = 该窗无 voicing（静音/清音）。 */
  freqHz: number | null;
}

export interface PitchAnalyzeOptions {
  windowSec?: number | undefined;
  hopSec?: number | undefined;
  minHz?: number | undefined;
  maxHz?: number | undefined;
  /** 归一化自相关的 voicing 门限（0-1）。 */
  clarityThreshold?: number | undefined;
}

/** 单窗归一化自相关基频估计；无 voicing 返回 null（不臆造频率）。 */
export function estimateWindowF0(
  frame: Float32Array,
  sampleRate: number,
  minHz = 60,
  maxHz = 400,
  clarityThreshold = 0.45
): number | null {
  const n = frame.length;
  if (n < 16 || sampleRate <= 0) return null;
  const mean = frame.reduce((sum, value) => sum + value, 0) / n;
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const v = frame[i]! - mean;
    energy += v * v;
  }
  if (!Number.isFinite(energy) || energy < 1e-8) return null;

  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(n - 1, Math.ceil(sampleRate / minHz));
  if (maxLag <= minLag) return null;

  let bestLag = -1;
  let bestCorr = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    for (let i = 0; i + lag < n; i++) {
      corr += (frame[i]! - mean) * (frame[i + lag]! - mean);
    }
    const normalized = corr / energy;
    if (normalized > bestCorr) {
      bestCorr = normalized;
      bestLag = lag;
    }
  }
  if (bestLag < 0 || bestCorr < clarityThreshold) return null;
  return sampleRate / bestLag;
}

/** 整段 PCM → f0 轮廓（逐窗 hop，无 voicing 记 null）。 */
export function estimatePitchContour(
  samples: Float32Array,
  sampleRate: number,
  options?: PitchAnalyzeOptions
): PitchContourPoint[] {
  const windowSec = options?.windowSec ?? 0.04;
  const hopSec = options?.hopSec ?? 0.02;
  const minHz = options?.minHz ?? 60;
  const maxHz = options?.maxHz ?? 400;
  const clarity = options?.clarityThreshold ?? 0.45;
  const windowSize = Math.max(16, Math.floor(sampleRate * windowSec));
  const hopSize = Math.max(8, Math.floor(sampleRate * hopSec));
  const out: PitchContourPoint[] = [];
  if (samples.length < windowSize || sampleRate <= 0) return out;
  for (let start = 0; start + windowSize <= samples.length; start += hopSize) {
    const frame = samples.slice(start, start + windowSize);
    out.push({
      timeSec: start / sampleRate,
      freqHz: estimateWindowF0(frame, sampleRate, minHz, maxHz, clarity),
    });
  }
  return out;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? null)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export interface PitchSegment {
  startSec: number;
  endSec: number;
  expected: 'H' | 'L';
  hz: number;
}

/** Divide the voiced span into equal time ranges. This is not syllable alignment. */
export function pitchEvidence(
  contour: PitchContourPoint[],
  expected: Array<'H' | 'L'>,
): PitchSegment[] | null {
  const voiced = contour.filter(p => p.freqHz !== null && Number.isFinite(p.freqHz) && p.freqHz > 0);
  if (!expected.length || !voiced.length || voiced.length / contour.length < 0.3) return null;
  const first = contour.indexOf(voiced[0]!);
  const length = contour.lastIndexOf(voiced.at(-1)!) - first + 1;
  const segments: PitchSegment[] = [];
  for (const [index, target] of expected.entries()) {
    const start = first + Math.floor(index * length / expected.length);
    const end = first + Math.floor((index + 1) * length / expected.length);
    const values = contour.slice(start, end).map(p => p.freqHz)
      .filter((f): f is number => f !== null && Number.isFinite(f) && f > 0);
    if (values.length < 2 || values.length / (end - start) < 0.3) return null;
    const hz = median(values);
    if (hz === null) return null;
    segments.push({ startSec: contour[start]!.timeSec, endSec: contour[end - 1]!.timeSec,
      expected: target, hz: Math.round(hz) });
  }
  return segments;
}
