import { afterEach, expect, test } from 'bun:test';
import { checkForAppUpdate } from './app-updater.js';

const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'window', original);
  else Reflect.deleteProperty(globalThis, 'window');
});

function desktop(invoke: (command: string, args?: unknown) => Promise<unknown>) {
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } } },
  });
}

const offer = { version: '2.1.0', kind: 'delta' as const, bytes: 128, fullBytes: 4096, notes: '' };

test('startup, header and settings share one active check, manual retry checks again', async () => {
  const calls: string[] = [];
  desktop(async command => { calls.push(command); return offer; });
  const results = await Promise.all([checkForAppUpdate(), checkForAppUpdate(), checkForAppUpdate()]);
  expect(calls).toHaveLength(1);
  expect(results).toEqual([offer, offer, offer]);
  expect(calls).toEqual(['check_app_update']);
  await checkForAppUpdate();
  expect(calls).toHaveLength(2);
});

test('offline and malformed responses never report already up to date', async () => {
  desktop(async () => { throw new Error('offline'); });
  await expect(checkForAppUpdate()).rejects.toThrow('offline');
  desktop(async () => ({}));
  await expect(checkForAppUpdate()).rejects.toThrow();
  desktop(async () => null);
  expect(await checkForAppUpdate()).toBeNull();
});
