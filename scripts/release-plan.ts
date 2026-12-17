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

// Only a complete release may become the shared /latest target of existing desktop clients.
export function releasePlan(input: {
  version: string; latest: string; live: boolean; managed: boolean; names: string[];
}) {
  const { version, latest, live, managed, names } = input;
  if (live && !managed) throw new Error('Refusing to change an existing public release');
  if (Bun.semver.order(stableVersion(latest), stableVersion(version)) >= 0)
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
  return { ready, promote: ready.length === platforms.length };
}
