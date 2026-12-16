import { z } from 'zod';
import { detectTauri } from './capabilities.js';
import { tauriInvoke } from './tauri-capabilities.js';

const offer = z.object({
  version: z.string().min(1),
  notes: z.string(),
  kind: z.enum(['delta', 'full', 'cached']),
  bytes: z.number().int().nonnegative().nullable(),
  fullBytes: z.number().int().positive().nullable(),
});

export type AvailableAppUpdate = z.infer<typeof offer>;
let checking: Promise<AvailableAppUpdate | null> | undefined;

export async function checkForAppUpdate(): Promise<AvailableAppUpdate | null> {
  if (!detectTauri()) return null;
  return checking ??= tauriInvoke('check_app_update')
    .then(value => offer.nullable().parse(value))
    .finally(() => { checking = undefined; });
}

export async function prepareAppUpdate(version: string, full = false): Promise<AvailableAppUpdate> {
  const ready = offer.parse(await tauriInvoke('prepare_app_update', { version, full }));
  if (ready.version !== version || ready.kind !== 'cached') throw new Error('更新包尚未就绪');
  return ready;
}

export function installAppUpdate(version: string) {
  return tauriInvoke('install_app_update', { version });
}

export function setInstallOnClose(enabled: boolean) {
  return tauriInvoke('set_install_on_close', { enabled });
}
