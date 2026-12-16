import { describe, expect, it } from 'bun:test';
import {
  estimatePitchContour,
  estimateWindowF0,
  pitchEvidence,
} from '../pitch-analyze.js';

/** 合成指定频率的正弦窗（测试用标准信号，杜绝随机）。 */
function sineWave(freqHz: number, sampleRate: number, seconds: number): Float32Array {
  const n = Math.floor(sampleRate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

function concat(parts: Float32Array[]): Float32Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

describe('estimateWindowF0', () => {
  it('detects sine pitch and rejects silence', () => {
    const wave = sineWave(220, 8000, 0.1);
    const f0 = estimateWindowF0(wave, 8000);
    expect(f0).not.toBeNull();
    // 自相关峰值落在最近整数 lag，容差半个 lag 步进
    expect(Math.abs((f0 ?? 0) - 220)).toBeLessThan(12);
    expect(estimateWindowF0(new Float32Array(800), 8000)).toBeNull();
    expect(estimateWindowF0(new Float32Array(800).fill(0.25), 8000)).toBeNull();
  });
});

describe('pitchEvidence', () => {
  it('preserves the frequency and time evidence for both matching and inverted contours', () => {
    for (const [first, second] of [[300, 180], [180, 300]] as const) {
      const samples = concat([sineWave(first, 8000, 0.4), sineWave(second, 8000, 0.4)]);
      const result = pitchEvidence(estimatePitchContour(samples, 8000), ['H', 'L']);
      expect(result?.map(s => s.expected)).toEqual(['H', 'L']);
      expect(Math.abs(result![0]!.hz - first)).toBeLessThan(12);
      expect(Math.abs(result![1]!.hz - second)).toBeLessThan(12);
      expect(result![0]!.endSec).toBeLessThan(result![1]!.startSec);
    }
  });

  it('does not assess silence, noise, insufficient or missing ranges', () => {
    const contour = (values: Array<number | null>) => values.map((freqHz, index) => ({ timeSec: index * 0.02, freqHz }));
    for (const values of [[], [null, null], [100, 150], [100, 110, null, null, null, null, 200, 220],
      [NaN, Infinity, 180, 200, 210, 220], [...Array(30).fill(null), 180, 180, 220, 220, 200, 200]]) {
      expect(pitchEvidence(contour(values), ['L', 'H', 'L'])).toBeNull();
    }
    let seed = 12;
    const noise = Float32Array.from({ length: 8000 }, () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 2147483648 - 1;
    });
    expect(pitchEvidence(estimatePitchContour(noise, 8000), ['H', 'L'])).toBeNull();
    expect(pitchEvidence(contour([200, 180]), [])).toBeNull();
  });
});
