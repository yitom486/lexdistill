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
    expect(Math.abs((f0 ?? 0) - 220)).toBeLessThan(1);
    expect(estimateWindowF0(new Float32Array(800), 8000)).toBeNull();
    expect(estimateWindowF0(new Float32Array(800).fill(0.25), 8000)).toBeNull();
  });

  it('rejects tones outside the measurement band without reporting a lower octave', () => {
    for (const rate of [8000, 16000, 44100, 48000]) {
      for (const hz of [48, 59, 401, 440, 500, 680, 880]) {
        expect(estimateWindowF0(sineWave(hz, rate, 0.04), rate)).toBeNull();
      }
      const high = sineWave(440, rate, 0.4);
      expect(pitchEvidence(estimatePitchContour(high, rate), ['H', 'L'])).toBeNull();
      expect(estimateWindowF0(high, rate, 60, 480)).toBeCloseTo(440, 0);
      for (const hz of [60, 70, 110, 183, 220, 300, 392, 400]) {
        const value = estimateWindowF0(sineWave(hz, rate, 0.04), rate);
        expect(value).not.toBeNull();
        expect(Math.abs(value! - hz)).toBeLessThan(2);
      }
    }
  });

  it('keeps the fundamental of a harmonic signal and rejects invalid samples or analysis parameters', () => {
    const rate = 48000;
    const signal = sineWave(150, rate, 0.04).map((value, i) =>
      0.1 + value * 0.25 + 0.6 * Math.sin(2 * Math.PI * i * 300 / rate));
    expect(estimateWindowF0(signal, rate)).toBeCloseTo(150, 0);
    expect(estimateWindowF0(signal, NaN)).toBeNull();
    expect(estimatePitchContour(signal, rate, { hopSec: -1 })).toEqual([]);
    expect(estimatePitchContour(signal, rate, { windowSec: 0 })).toEqual([]);
    expect(estimateWindowF0(signal, rate, 400, 60)).toBeNull();
    expect(estimateWindowF0(signal, rate, 60, 400, NaN)).toBeNull();
    signal[5] = Number.NaN;
    expect(estimateWindowF0(signal, rate)).toBeNull();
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
