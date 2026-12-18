export const platforms = ['windows', 'linux', 'macos'] as const;
export type Platform = typeof platforms[number];

export function stableVersion(version: string) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error('Expected a stable version');
  return version;
}

export function bundleFiles(version: string, platform: Platform): string[] {
  const base = 'LexDistill_' + stableVersion(version);
  const signed = (name: string) => [name, name + '.sig'];
  switch (platform) {
    case 'windows': return [...signed(base + '_x64-setup.exe'), ...signed(base + '_x64_en-US.msi')];
    case 'linux': return [...signed(base + '_amd64.deb'), ...signed('LexDistill-' + version + '-1.x86_64.rpm')];
    case 'macos': return [...signed(base + '_aarch64.app.tar.gz'), base + '_aarch64.dmg'];
    default: throw new Error('Unknown platform');
  }
}

// Both default desktop builds must be complete before the shared updater feed moves.
export function releasePlan(input: {
  version: string; latest: string; live: boolean; managed: boolean; names: string[];
}) {
  const { version, latest, live, managed, names } = input;
  if (live && !managed) throw new Error('Refusing to change an existing public release');
  const order = Bun.semver.order(stableVersion(latest), stableVersion(version));
  if (order > 0 || (order === 0 && !(live && managed)))
    throw new Error('Release must advance the installed version');
  const remaining = new Set(names);
  if (remaining.size !== names.length) throw new Error('Duplicate release asset');
  const ready = platforms.filter(platform => {
    const required = bundleFiles(version, platform);
    if (!required.every(name => remaining.has(name))) return false;
    for (const name of required) remaining.delete(name);
    return true;
  });
  if (!ready.length || remaining.size) throw new Error('Incomplete or unexpected release assets: ' + [...remaining].join(', '));
  const promote = ready.includes('windows') && ready.includes('linux');
  if (order === 0 && !promote) throw new Error('Cannot drop a published desktop platform');
  return { ready, promote };
}

// A later Apple build must reproduce the already published feed byte for byte
// after removing just the two new aliases. Binary uploads are never replaced.
export function extendsDesktopFeed(before: string, next: { version: string; platforms: Record<string, unknown> }) {
  const { 'darwin-aarch64-app': app, 'darwin-aarch64': alias, ...desktop } = next.platforms;
  return !!app && !!alias && !!desktop['linux-x86_64'] && !!desktop['windows-x86_64'] &&
    JSON.stringify({ ...next, platforms: desktop }) === before;
}

export function deltaBase(current: string, latest: string, body: string) {
  if (current !== latest) return latest;
  const base = /^<!-- lexdistill-delta-base v([0-9.]+) -->$/m.exec(body)?.[1];
  if (!base || Bun.semver.order(stableVersion(base), current) >= 0) throw new Error('Missing or invalid delta base');
  return base;
}
