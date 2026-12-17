import { describeMicError } from '../lib/mic-error.js';
import { useInputDevices } from './useInputDevices.js';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useAudioInputStore } from '../stores/useAudioInputStore.js';

export const MIC_TEST_SECONDS = 30;

export type MicPermissionState = 'idle' | 'requesting' | 'granted' | 'denied' | 'unsupported';
export interface UseMicrophoneTesterResult {
  devices: MediaDeviceInfo[];
  devicesReady: boolean;
  devicesError: string | null;
  selectedDeviceId: string;
  setSelectedDeviceId: (id: string) => void;
  permissionState: MicPermissionState;
  isTesting: boolean;
  inputLevel: number;
  errorMessage: string | null;
  startTest: () => Promise<void>;
  stopTest: () => void;
  refreshDevices: () => Promise<void>;
}

export function useMicrophoneTester(): UseMicrophoneTesterResult {
  const selectedDeviceId = useAudioInputStore((s) => s.preferredDeviceId);
  const setSelectedDeviceId = useAudioInputStore((s) => s.setPreferredDeviceId);
  const { devices, devicesReady, devicesError, refreshDevices } = useInputDevices();
  const [permissionState, setPermissionState] = useState<MicPermissionState>('idle');
  const [isTesting, setIsTesting] = useState(false);
  const [inputLevel, setInputLevel] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const mounted = useRef(true);
  const requestEpoch = useRef(0);
  const requesting = useRef(false);
  const deadline = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameIdRef = useRef<number | null>(null);

  const stopTest = useCallback(() => {
    requestEpoch.current++;
    requesting.current = false;
    if (deadline.current !== null) window.clearTimeout(deadline.current);
    deadline.current = null;
    if (animFrameIdRef.current !== null) cancelAnimationFrame(animFrameIdRef.current);
    animFrameIdRef.current = null;
    streamRef.current?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    streamRef.current = null;
    void audioContextRef.current?.close().catch(() => {});
    audioContextRef.current = null;
    analyserRef.current = null;
    if (mounted.current) {
      setIsTesting(false);
      setInputLevel(0);
      setPermissionState((state) => state === 'requesting' ? 'idle' : state);
    }
  }, []);

  const startTest = useCallback(async () => {
    if (requesting.current || !mounted.current) return;
    stopTest();
    const epoch = requestEpoch.current;
    const current = () => mounted.current && epoch === requestEpoch.current;
    setErrorMessage(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermissionState('unsupported');
      setErrorMessage('当前运行环境不支持音频采集 API。');
      return;
    }
    requesting.current = true;
    setPermissionState('requesting');
    const interrupt = (message: string) => {
      if (!current()) return;
      stopTest();
      setErrorMessage(message);
    };
    deadline.current = window.setTimeout(() => interrupt('等待麦克风授权超时，请重试。'), 20_000);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : true,
      });
      // 权限对话框无法程序取消；迟到授权必须立即释放，不开始采集。
      if (!current()) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      window.clearTimeout(deadline.current);
      deadline.current = window.setTimeout(() => {
        if (current()) stopTest();
      }, MIC_TEST_SECONDS * 1000);
      streamRef.current = stream;
      stream.getTracks().forEach((track) => {
        track.onended = () => interrupt('麦克风连接已断开，请检查设备后重试。');
      });
      setPermissionState('granted');
      const Constructor = window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Constructor();
      audioContextRef.current = ctx;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      ctx.createMediaStreamSource(stream).connect(analyser);
      analyserRef.current = analyser;
      setIsTesting(true);
      void refreshDevices();
      const data = new Float32Array(analyser.fftSize);
      const updateLevel = () => {
        if (!current() || !analyserRef.current) return;
        analyser.getFloatTimeDomainData(data);
        let peak = 0;
        for (const value of data) peak = Math.max(peak, Math.abs(value));
        setInputLevel(Math.min(100, Math.round(peak * 100)));
        animFrameIdRef.current = requestAnimationFrame(updateLevel);
      };
      animFrameIdRef.current = requestAnimationFrame(updateLevel);
    } catch (err) {
      if (!current()) return;
      const permissionGranted = streamRef.current !== null;
      stopTest();
      const name = err instanceof Error ? err.name : '';
      const denied = name === 'NotAllowedError' || name === 'SecurityError';
      setPermissionState(denied ? 'denied' : permissionGranted ? 'granted' : 'idle');
      const missing = name === 'NotFoundError' || name === 'OverconstrainedError';
      if (missing && selectedDeviceId) {
        setErrorMessage('未找到所选麦克风，请刷新设备或改用系统默认。');
      } else if (missing || denied || name === 'NotReadableError' || name === 'AbortError') {
        setErrorMessage(describeMicError(err));
      } else {
        setErrorMessage('无法启动麦克风测试，请检查设备后重试。');
      }
    } finally {
      if (current()) requesting.current = false;
    }
  }, [selectedDeviceId, stopTest, refreshDevices]);

  useEffect(() => {
    mounted.current = true;
    if (!navigator.mediaDevices?.enumerateDevices) setPermissionState('unsupported');
    const hide = () => { if (document.hidden) stopTest(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stopTest);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stopTest);
      mounted.current = false;
      stopTest();
    };
  }, [stopTest]);

  return { devices, devicesReady, devicesError, selectedDeviceId, setSelectedDeviceId,
    permissionState, isTesting, inputLevel, errorMessage, startTest, stopTest, refreshDevices };
}
