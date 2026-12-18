import { expect, test } from 'bun:test';
import { deltaBase, extendsDesktopFeed, releasePlan, bundleFiles, type Platform } from './release-plan';

const version = '0.3.0';
const files = (...systems: Platform[]) => systems.flatMap(system => bundleFiles(version, system));
const plan = (names: string[], live = false, managed = false, latest = '0.2.1') =>
  releasePlan({ version, names, live, managed, latest });

test('promote signed Windows and Linux together without waiting for the Mac build', () => {
  expect(plan(files('windows', 'linux'))).toEqual({ ready: ['windows', 'linux'], promote: true });
  expect(plan(files('windows', 'linux'), true, true).promote).toBe(true);
  expect(plan(files('windows')).promote).toBe(false);
  expect(plan(files('windows', 'macos')).promote).toBe(false);
  expect(plan(files('linux', 'macos')).promote).toBe(false);
  expect(plan(files('linux'))).toEqual({ ready: ['linux'], promote: false });
});

test('a supplemental Apple Silicon build can complete only our own partial release', () => {
  const all = files('windows', 'linux', 'macos');
  expect(plan(all, true, true).promote).toBe(true);
  expect(() => plan(all, true, false)).toThrow();
  expect(plan(all, true, true, version).promote).toBe(true);
  expect(() => plan(all, true, false, version)).toThrow();
  expect(() => plan(all, false, true, version)).toThrow();
  expect(() => plan(files('macos'), true, true, version)).toThrow();
  expect(() => plan(all, false, false, '1.0.0')).toThrow();
});

test('never publish incomplete, unexpected, unsigned, or cross-version assets', () => {
  const linux = files('linux');
  for (const names of [[], linux.slice(1), linux.slice(0,-1), [...linux, 'wrong.exe'],
    [...linux, linux[0]!], [...linux, 'latest.json'], files('windows').map(name => name.replace(version,'0.1.2')),
    files('macos').filter(n => !n.endsWith('.dmg'))]) {
    expect(() => plan(names)).toThrow();
  }
});

test('same-tag completion preserves the previous delta base and only appends the two Mac keys', () => {
  expect(deltaBase(version, '0.2.1', '')).toBe('0.2.1');
  expect(deltaBase(version, version, '<!-- lexdistill-delta-base v0.2.1 -->')).toBe('0.2.1');
  for (const value of ['', '0.3.0', '0.3.1', '1...']) {
    expect(() => deltaBase(version, version, '<!-- lexdistill-delta-base v' + value + ' -->')).toThrow();
  }
  const desktop = { 'linux-x86_64': 'deb', 'windows-x86_64': 'nsis' };
  const before = JSON.stringify({ version, platforms: desktop });
  const next = { version, platforms: { ...desktop, 'darwin-aarch64-app': 'app', 'darwin-aarch64': 'app' } };
  expect(extendsDesktopFeed(before, next)).toBe(true);
  expect(extendsDesktopFeed(before, { version, platforms: desktop })).toBe(false);
  expect(extendsDesktopFeed(before, { ...next, version: '1.0.0' })).toBe(false);
  expect(extendsDesktopFeed(before, { ...next, platforms: { ...next.platforms, 'windows-x86_64': 'changed' } })).toBe(false);
  expect(extendsDesktopFeed(before, { ...next, platforms: { ...next.platforms, extra: true } })).toBe(false);
});
