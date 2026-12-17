/** Test-only audio graph. Tests explicitly deliver the frames owned by each session. */
export function installMicFixture(sampleRate: number) {
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = { context: globals.AudioContext, node: globals.AudioWorkletNode };
  const fixture = {
    contexts: 0, closes: 0, portCloses: 0, failContext: false,
    module: '', maxFrames: 0, emit: (_data: unknown) => {},
    finishSamples: new Float32Array([0.5, -0.5]),
    restore() { globals.AudioContext = saved.context; globals.AudioWorkletNode = saved.node; },
  };
  globals.AudioContext = class {
    constructor() {
      fixture.contexts++;
      if (fixture.failContext) throw new Error('context failed');
    }
    sampleRate = sampleRate;
    state = 'running';
    destination = {};
    audioWorklet = { addModule: async (url: string) => { fixture.module = url; } };
    async resume() {}
    createAnalyser() { return { fftSize: 0, connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    async close() { fixture.closes++; }
  };
  globals.AudioWorkletNode = class {
    port = {
      onmessage: null as ((e: { data: unknown }) => void) | null,
      close: () => { fixture.portCloses++; },
      postMessage: (message: string) => {
        if (message === 'finish') queueMicrotask(() => this.port.onmessage?.({ data: fixture.finishSamples }));
      },
    };
    constructor(_context: unknown, _name: string, options: AudioWorkletNodeOptions) {
      fixture.maxFrames = options.processorOptions?.['maxFrames'] as number;
      fixture.emit = (data) => this.port.onmessage?.({ data });
    }
    connect() { queueMicrotask(() => this.port.onmessage?.({ data: 'started' })); }
    disconnect() {}
  };
  return fixture;
}
