export interface PitchCapture {
  stream: MediaStream | null;
  context: AudioContext | null;
  recorder: MediaRecorder | null;
  frame: number | null;
  finishStop: (() => void) | null;
  chunks: Blob[];
  deadline?: ReturnType<typeof setTimeout>;
}

export function releaseCapture(capture: PitchCapture) {
  clearTimeout(capture.deadline);
  if (capture.frame !== null) cancelAnimationFrame(capture.frame);
  capture.finishStop?.();
  if (capture.recorder) {
    capture.recorder.onerror = null;
    capture.recorder.ondataavailable = null;
    capture.recorder.onstop = null;
    try { if (capture.recorder.state !== 'inactive') capture.recorder.stop(); } catch { /* Already stopped. */ }
  }
  capture.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
  capture.chunks.length = 0;
  void capture.context?.close().catch(() => {});
  capture.stream = null;
  capture.context = null;
}

/** Final dataavailable precedes stop. A missed stop event is a failure, not partial success. */
export function stopCapture(capture: PitchCapture): Promise<void> {
  return new Promise((resolve, reject) => {
    const recorder = capture.recorder;
    if (!recorder) { reject(new Error('未检测到录音数据，请重新录音。')); return; }
    const finish = (cause?: unknown) => {
      clearTimeout(timer);
      capture.finishStop = null;
      recorder.onstop = null;
      if (cause) reject(cause); else resolve();
    };
    const timer = setTimeout(() => finish(new Error('录音结束事件未收到，请重试。')), 500);
    capture.finishStop = () => finish();
    recorder.onstop = () => finish();
    try { recorder.stop(); } catch (cause) { finish(cause); }
  });
}
