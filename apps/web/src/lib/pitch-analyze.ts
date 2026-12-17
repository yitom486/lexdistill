import { PitchDetector } from 'pitchy';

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
  /** McLeod 检测结果的清晰度门限（0-1）。 */
  clarityThreshold?: number | undefined;
}

function detectorFor(size: number, rate: number, min: number, max: number, threshold: number) {
  if (![size, rate, min, max, threshold].every(Number.isFinite) || size < 16 || rate <= 0 ||
      min <= 0 || max <= min || max >= rate / 2 || threshold < 0 || threshold > 1) return null;
  const detector = PitchDetector.forFloat32Array(size);
  const centered = new Float32Array(size);
  return (frame: Float32Array): number | null => {
    const mean = frame.reduce((sum, value) => sum + value, 0) / size;
    let energy = 0;
    for (let i = 0; i < size; i++) {
      const value = frame[i]! - mean;
      centered[i] = value;
      energy += value * value;
    }
    if (!Number.isFinite(energy) || energy < 1e-8) return null;

    // Find the period first. Restricting the peak search to the configured band
    // can turn an out-of-range 440 Hz input into a convincing 220 Hz reading.
    const [hz, clarity] = detector.findPitch(centered, rate);
    // Up to 0.1 Hz of interpolation error at the inclusive boundaries (8 kHz, 40 ms).
    // Keep the estimate intact. Only the evidence table rounds to whole Hz.
    if (!Number.isFinite(hz) || !Number.isFinite(clarity) || clarity < threshold ||
        hz < min - 0.1 || hz > max + 0.1 || hz * size < 2 * rate) return null;
    return hz;
  };
}

export function estimateWindowF0(
  frame: Float32Array,
  sampleRate: number,
  minHz = 60,
  maxHz = 400,
  clarityThreshold = 0.45
): number | null {
  return detectorFor(frame.length, sampleRate, minHz, maxHz, clarityThreshold)?.(frame) ?? null;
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
  if (!Number.isFinite(windowSec) || !Number.isFinite(hopSec) || windowSec <= 0 || hopSec <= 0) return [];
  const windowSize = Math.max(16, Math.floor(sampleRate * windowSec));
  const hopSize = Math.max(8, Math.floor(sampleRate * hopSec));
  const out: PitchContourPoint[] = [];
  if (samples.length < windowSize || !Number.isFinite(hopSize)) return out;
  const detect = detectorFor(windowSize, sampleRate, minHz, maxHz, clarity);
  if (!detect) return out;
  for (let start = 0; start + windowSize <= samples.length; start += hopSize) {
    const frame = samples.subarray(start, start + windowSize);
    out.push({
      timeSec: start / sampleRate,
      freqHz: detect(frame),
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
