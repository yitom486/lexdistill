// The browser mixes to mono before process(). Outputs stay silent, even with speakers on.
class MicPcmProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { maxFrames } }) {
    super();
    this.buffer = new Float32Array(maxFrames);
    this.length = 0;
    this.port.onmessage = ({ data }) => {
      if (data === 'finish') this.finish();
    };
  }

  finish() {
    if (!this.buffer) return;
    const frames = this.buffer.subarray(0, this.length);
    this.buffer = null;
    this.port.postMessage(frames, [frames.buffer]);
  }

  process(inputs) {
    if (!this.buffer) return false;
    const channel = inputs[0]?.[0];
    if (!channel?.length) return true;
    if (!this.length) this.port.postMessage('started');
    const remaining = this.buffer.length - this.length;
    this.buffer.set(channel.length <= remaining ? channel : channel.subarray(0, remaining), this.length);
    this.length += Math.min(channel.length, remaining);
    if (this.length === this.buffer.length) this.finish();
    return this.buffer !== null;
  }
}

registerProcessor('lexdistill-mic', MicPcmProcessor);
