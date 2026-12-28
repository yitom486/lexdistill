import type { DownloadPayload, PlatformCapabilities, PickFileOptions } from './capabilities.js';
import { WebPlatformCapabilities } from './web-capabilities.js';

/**
 * Tauri 桌面壳平台能力实现。
 *
 * 优先经 `window.__TAURI__.core.invoke` 调用桌面壳注册的 Rust 命令：
 *   - `platform_open_external_url`  { url: string }
 *   - `platform_clipboard_write_text` { text: string }
 *   - `platform_save_text_file`       { filename, content, mimeType }
 * 任意 invoke 不可用或失败时，平滑回退到 Web 实现（Tauri WebView 同样支持这些 Web API）。
 *
 * 桌面壳命令由 `apps/desktop/src-tauri` 注册（P4-B 后续步骤），未落地前以 Web 回退运行，
 * 因此本实现可先在 Web 构建中安全存在（detectTauri 为 false 时不会被实例化）。
 */
export class TauriPlatformCapabilities implements PlatformCapabilities {
  readonly environment = 'tauri' as const;
  private readonly fallback = new WebPlatformCapabilities();

  isDesktop(): boolean {
    return true;
  }

  getUserAgent(): string {
    return this.fallback.getUserAgent();
  }

  async downloadFile(payload: DownloadPayload): Promise<void> {
    try {
      await tauriInvoke('platform_save_text_file', {
        filename: payload.filename,
        content: payload.content,
        mimeType: payload.mimeType ?? 'application/octet-stream',
      });
    } catch {
      await this.fallback.downloadFile(payload);
    }
  }

  async openExternalUrl(url: string): Promise<void> {
    try {
      await tauriInvoke('platform_open_external_url', { url });
    } catch {
      await this.fallback.openExternalUrl(url);
    }
  }

  async clipboardWriteText(text: string): Promise<void> {
    try {
      await tauriInvoke('platform_clipboard_write_text', { text });
    } catch {
      await this.fallback.clipboardWriteText(text);
    }
  }

  async pickFile(options?: PickFileOptions): Promise<string | null> {
    try {
      const res = await tauriInvoke('platform_pick_file', {
        filterName: options?.filterName ?? '所有支持的文件',
        extensions: options?.extensions ?? [],
      });
      return typeof res === 'string' && res.trim() ? res.trim() : null;
    } catch {
      return null;
    }
  }
}

// 用户取消由桌面壳返回 null，其他无效回执均不能报告成功。
export async function backupDesktopDatabase(): Promise<string | null> {
  const dest = await tauriInvoke('platform_backup_database');
  if (dest === null) return null;
  if (typeof dest !== 'string' || !dest.trim()) throw new Error('无法确认备份文件，请检查保存位置。');
  return dest;
}

export interface DesktopGatewayConnection {
  port: number;
  httpUrl: string;
  wsUrl: string;
}

/** 读取桌面壳为本次进程选择的 Gateway 端口。 */
export async function getDesktopGatewayConnection(): Promise<DesktopGatewayConnection | null> {
  const raw = await tauriInvoke('gateway_connection');
  if (raw === null) return null; // Explicit --review-only launch.
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('桌面壳未返回有效的 Gateway 配置');
  }

  const value = raw as Record<string, unknown>;
  const port = typeof value.port === 'number' ? value.port : NaN;
  const httpUrl = typeof value.http_url === 'string' ? value.http_url : '';
  const wsUrl = typeof value.ws_url === 'string' ? value.ws_url : '';
  if (!Number.isInteger(port) || port <= 15_000 || port > 65_535) {
    throw new Error('桌面壳返回的 Gateway 端口无效');
  }
  if (
    httpUrl !== `http://localhost:${port}` ||
    wsUrl !== `ws://localhost:${port}/ws`
  ) {
    throw new Error('桌面壳返回的 Gateway 地址无效');
  }
  return { port, httpUrl, wsUrl };
}

/** 调用 Tauri 全局 invoke；未注入时抛错以触发回退。 */
type InvokeArgs = Record<string, unknown> | Uint8Array;
type InvokeOptions = { headers: Record<string, string> };
export function tauriInvoke(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<unknown> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Tauri invoke 不可用：无 window'));
  }
  const w = window as unknown as {
    __TAURI__?: { core?: { invoke?: (cmd: string, args?: InvokeArgs, options?: InvokeOptions) => Promise<unknown> } };
  };
  const invoke = w.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') {
    return Promise.reject(new Error('Tauri invoke 不可用：未注入 __TAURI__.core.invoke'));
  }
  return options ? invoke(cmd, args, options) : invoke(cmd, args);
}

/** 最小化桌面窗口 */
export async function minimizeDesktopWindow(): Promise<void> {
  await tauriInvoke('platform_window_minimize');
}

/** 切换最大化/还原桌面窗口，返回切换后是否为最大化 */
export async function toggleMaximizeDesktopWindow(): Promise<boolean> {
  const isMax = await tauriInvoke('platform_window_toggle_maximize');
  return Boolean(isMax);
}

/** 查询桌面窗口当前是否最大化 */
export async function isDesktopWindowMaximized(): Promise<boolean> {
  const isMax = await tauriInvoke('platform_window_is_maximized');
  return Boolean(isMax);
}

/** 关闭桌面窗口（触发优雅退出流程） */
export async function closeDesktopWindow(): Promise<void> {
  await tauriInvoke('platform_window_close');
}

