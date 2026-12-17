/** Manual loopback-only recorder check. Chrome owns a fresh profile and a synthetic microphone. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VOICE_SAMPLE_RATE, VOICE_SECONDS } from '../../packages/shared/src/voice.js';
import { decodeCoachAudio } from '../../apps/gateway/src/runtime/handlers/coach-audio.js';

const bundle = await Bun.build({
  entrypoints: [join(import.meta.dir, '../../apps/web/src/lib/coach-recorder.ts')],
  target: 'browser', format: 'esm',
});
if (!bundle.success || bundle.outputs.length !== 1) throw new AggregateError(bundle.logs);
const script = await bundle.outputs[0]!.text();
const nonce = crypto.randomUUID();
const page = `<!doctype html><script type="module">
import { captureVoice } from '/recorder.js';
const tracks = [];
const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia = async constraints => {
  const stream = await open(constraints);
  tracks.push(...stream.getAudioTracks());
  return stream;
};
const run = mode => new Promise((resolve, reject) => {
  const capture = captureVoice('', state => {
    if (state.phase === 'error') reject(new Error(state.message));
    if (state.phase === 'recording') {
      if (mode === 'cancel') {
        capture.cancel();
        setTimeout(resolve, 250);
      } else if (mode === 'manual') setTimeout(capture.finish, 1200);
    }
    if (state.phase === 'ready') {
      if (mode === 'cancel') return reject(new Error('cancelled recording published'));
      resolve(state.clip);
    }
  });
});
const report = result => fetch('/${nonce}', { method: 'POST', body: JSON.stringify(result) });
try {
  const clip = await run('manual');
  if (tracks[0]?.readyState !== 'ended') throw new Error('track still live after encoding');
  await run('cancel');
  const auto = await run('auto');
  await report({ clip, auto, tracks: tracks.map(track => track.readyState) });
} catch (e) { await report({ error: e.message }); }
</script>`;
const result = Promise.withResolvers<void>();
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, maxRequestBodySize: 2_000_000,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === '/mic-pcm.worklet.js') {
      return new Response(Bun.file(join(import.meta.dir, '../../apps/web/public/mic-pcm.worklet.js')), {
        headers: { 'Content-Type': 'text/javascript' },
      });
    }
    if (path === '/recorder.js') return new Response(script, { headers: { 'Content-Type': 'text/javascript' } });
    if (path === '/') return new Response(page, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
    if (req.method !== 'POST' || path !== '/' + nonce) return new Response(null, { status: 404 });
    try {
      const { clip, auto, tracks, error } = await req.json();
      if (error) throw new Error(error);
      if (JSON.stringify(tracks) !== '["ended","ended","ended"]') throw new Error('Unreleased tracks');
      const { bytes } = decodeCoachAudio(clip);
      if (bytes.length < 16044 || !bytes.subarray(44).some(b => b !== 0)) throw new Error('Insufficient signal');
      const full = decodeCoachAudio(auto).bytes;
      if (full.length !== 44 + (VOICE_SECONDS - 1) * VOICE_SAMPLE_RATE * 2 || !full.subarray(44).some(b => b !== 0)) {
        throw new Error('Invalid automatic capture length or empty recording');
      }
      console.info('Synthetic WAV validated', { manualBytes: bytes.length, autoBytes: full.length, tracks });
      result.resolve();
    } catch (e) { result.reject(e); }
    return new Response(null, { status: 204 });
  },
});
let profile: string | undefined;
const timer = setTimeout(() => result.reject(new Error('Recorder test timed out')), (VOICE_SECONDS + 20) * 1000);
try {
  profile = await mkdtemp(join(tmpdir(), 'lex-voice-chrome-'));
  const chrome = Bun.spawn(['google-chrome', '--headless=new', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
    '--disable-extensions', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--user-data-dir=' + profile, server.url.href], { stdout: 'ignore', stderr: 'ignore' });
  try {
    await Promise.race([result.promise, chrome.exited.then(code => { throw new Error('Chrome exited ' + code); })]);
  } finally {
    chrome.kill('SIGTERM');
    await chrome.exited;
  }
} finally {
  clearTimeout(timer);
  await server.stop(true);
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
