import { expect, test } from 'bun:test';
import { releasePlan, bundleFiles, type Platform } from './release-plan';

const version = '0.3.0';
const files = (...systems: Platform[]) => systems.flatMap(system => bundleFiles(version, system));
const plan = (names: string[], live = false, managed = false, latest = '0.2.1') =>
  releasePlan({ version, names, live, managed, latest });

test('two verified platforms can be published without changing the updater feed for old Macs', () => {
  expect(plan(files('windows', 'linux'))).toEqual({ ready: ['windows', 'linux'], promote: false });
  expect(plan(files('linux'))).toEqual({ ready: ['linux'], promote: false });
});

test('a supplemental Apple Silicon build can complete only our own partial release', () => {
  const all = files('windows', 'linux', 'macos');
  expect(plan(all, true, true).promote).toBe(true);
  expect(() => plan(all, true, false)).toThrow();
  expect(() => plan(all, true, true, version)).toThrow();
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
