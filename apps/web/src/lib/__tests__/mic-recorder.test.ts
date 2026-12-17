import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { recordMicrophone } from '../mic-recorder.js';
import { installMicFixture } from './mic-fixture.js';

function processor(maxFrames: number) {
  const messages: unknown[] = [];
  class Processor {
    port = { onmessage: undefined as unknown as (event: { data: string }) => void,
      postMessage(data: unknown) { messages.push(data); } };
    process(_inputs: Float32Array[][]) { return true; }
  }
  let constructor!: new (options: unknown) => Processor;
  runInNewContext(readFileSync(new URL('../../../public/mic-pcm.worklet.js', import.meta.url), 'utf8'), {
    AudioWorkletProcessor: Processor, Float32Array,
    registerProcessor(name: string, implementation: typeof constructor) {
      expect(name).toBe('lexdistill-mic');
      constructor = implementation;
    },
  });
  return { messages, mic: new constructor({ processorOptions: { maxFrames } }) };
}

it('limits actual worklet frames across varying render block sizes and emits once', () => {
  const { mic, messages } = processor(5);
  expect(mic.process([])).toBe(true);
  expect(messages).toEqual([]);
  expect(mic.process([[new Float32Array([0, 0.25])]])).toBe(true);
  expect(messages).toEqual(['started']);
  expect(mic.process([[new Float32Array([-0.5, 0.5, 0.25, -1])]])).toBe(false);
  mic.port.onmessage({ data: 'finish' });
  expect(messages).toEqual(['started', new Float32Array([0, 0.25, -0.5, 0.5, 0.25])]);
  expect(mic.process([])).toBe(false);
});

it('manual finish sends only captured frames without zero padding', () => {
  const { mic, messages } = processor(200);
  mic.process([[new Float32Array([0.25, 0.5])]]);
  mic.port.onmessage({ data: 'finish' });
  expect(messages).toEqual(['started', new Float32Array([0.25, 0.5])]);
});

it('rejects empty, corrupted, oversized or incomplete automatic captures and closes once', async () => {
  const fixture = installMicFixture(8000);
  const saved = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  let stops = 0;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    getUserMedia: async () => ({ getTracks: () => [{ stop() { stops++; } }] }),
  } });
  try {
    for (const invalid of [new Float32Array(), new Float32Array(800).fill(NaN),
      new Float32Array(801), new Float32Array(799), 'invalid']) {
      const ready = Promise.withResolvers<void>();
      const capture = recordMicrophone({ deviceId: '', durationMs: 100, onStart: () => ready.resolve() });
      await ready.promise;
      fixture.emit(invalid);
      await expect(capture.result).rejects.toThrow('录音数据');
      capture.cancel();
    }
    expect(fixture.closes).toBe(5);
    expect(stops).toBe(5);
    expect(fixture.portCloses).toBe(5);
  } finally {
    fixture.restore();
    if (saved) Object.defineProperty(navigator, 'mediaDevices', saved);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  }
});
