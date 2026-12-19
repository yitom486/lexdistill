import { configureGatewayBaseUrl } from '../lib/api-client.js';
import { gatewayClient } from '../lib/gateway-client.js';
import { detectTauri } from './capabilities.js';
import { getDesktopGatewayConnection } from './tauri-capabilities.js';

export class GatewayNotReady extends Error {
  constructor() {
    super('本地学习服务未就绪。请稍后重新连接，若仍然失败，请重启 LexDistill。');
  }
}

// 端口在 sidecar 开始监听之前就可能返回。只允许探测桌面壳指定的地址。
async function checkConnection(signal: AbortSignal) {
  const connection = await getDesktopGatewayConnection().catch(() => {
    throw new Error('无法取得桌面端的学习服务地址，请重新连接或重启 LexDistill。');
  });
  signal.throwIfAborted();
  if (connection === null) return null;
  const res = await fetch(connection.httpUrl + '/api/health', {
    signal, redirect: 'error', cache: 'no-store', credentials: 'omit',
  }).catch(() => { throw new GatewayNotReady(); });
  if (res.status === 503) throw new GatewayNotReady();
  const health: unknown = res.ok ? await res.json().catch(() => null) : null;
  if (!health || typeof health !== 'object' ||
      !('status' in health) || health.status !== 'ok' ||
      !('service' in health) || health.service !== 'LexDistill Agent Gateway' ||
      !('port' in health) || health.port !== connection.port ||
      !('bootId' in health) || typeof health.bootId !== 'string' || !health.bootId.trim()) {
    throw new Error('本地学习服务返回了异常信息，已停止连接。请重启 LexDistill。');
  }
  return connection;
}

export async function configureGatewayForRuntime(signal?: AbortSignal): Promise<boolean> {
  if (!detectTauri()) return true;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 2_000);
  let rejectPending!: (reason: Error) => void;
  const aborted = new Promise<never>((_, reject) => { rejectPending = reject; });
  const stop = () => rejectPending(new GatewayNotReady());
  controller.signal.addEventListener('abort', stop, { once: true });
  try {
    // IPC 本身不可中断。超时或卸载后，迟到的 IPC 结果不能发起请求或切换地址。
    const connection = await Promise.race([
      checkConnection(controller.signal),
      aborted,
    ]);
    controller.signal.throwIfAborted();
    if (connection === null) return false;
    configureGatewayBaseUrl(connection.httpUrl);
    gatewayClient.configure({ url: connection.wsUrl });
    return true;
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener('abort', stop);
    signal?.removeEventListener('abort', cancel);
  }
}
