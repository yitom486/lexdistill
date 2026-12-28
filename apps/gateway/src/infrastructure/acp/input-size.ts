import type { AgentImageAttachment } from '@lexdistill/agent-runtime';

// Reserve the transport envelope and data URI headers before creating a worker
// or claiming a model request. No attachment content is included in this hint.
export function imageInputSize(prompt: string, pages: readonly AgentImageAttachment[]) {
  const bytes = pages.reduce(
    (total, page) => total + 4 * Math.ceil(page.png.byteLength / 3) + 256,
    Buffer.byteLength(JSON.stringify(prompt)) + 64 * 1024,
  );
  return { bytes, images: pages.length };
}
// acp-client 0.1.4 limits both the JSONL frame and encoded native prompt.
export function fitsNativeInput(size: ReturnType<typeof imageInputSize>) {
  return size.images < 128 && size.bytes <= 8 * 1024 * 1024;
}
