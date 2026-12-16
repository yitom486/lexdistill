import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const repository = 'yitom486/lexdistill';
const limit = 512 * 1024 * 1024;

// Keep aliases for clients that predate installer-specific platform keys.
const targets = [
  ['linux-x86_64-deb', '_amd64.deb', 'linux-x86_64'],
  ['linux-x86_64-rpm', '.x86_64.rpm'],
  ['windows-x86_64-nsis', '_x64-setup.exe', 'windows-x86_64'],
  ['windows-x86_64-msi', '.msi'],
  ['darwin-aarch64-app', '_aarch64.app.tar.gz', 'darwin-aarch64'],
] as const;

function run(command: string, ...args: string[]) {
  return execFileSync(command, args, { encoding: 'utf8', timeout: 600_000 }).trim();
}

function digest(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function version(value: string) {
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(value)) throw new Error('Invalid release version');
  return value;
}

export function prepareArtifact(dir: string, name: string, current: string, publicKey: string,
  base?: { name: string; version: string }) {
  const path = join(dir, name);
  const size = statSync(path).size;
  if (!size || size > limit) throw new Error('Invalid updater package size');
  const signature = readFileSync(path + '.sig', 'utf8').trim();
  const decoded = Buffer.from(signature, 'base64').toString();
  const trusted = decoded.split('\n').find(line => line.startsWith('trusted comment:'));
  if (!trusted?.split('\t').includes('version:' + version(current))) {
    throw new Error('Missing or mismatched signed version for ' + name);
  }
  const key = Buffer.from(publicKey, 'base64').toString().trim().split('\n').at(-1)!;
  writeFileSync(path + '.minisig', decoded);
  run('minisign', '-Vm', path, '-P', key, '-x', path + '.minisig');
  const url = 'https://github.com/' + repository + '/releases/download/v' + current + '/' + name;
  const artifact = { url, signature, size, sha256: digest(path) };
  if (!base) return artifact;

  const from = version(base.version);
  const previous = join(dir, base.name);
  const patch = path + '.from-' + from + '.zst';
  run('zstd', '-q', '-f', '-3', '--patch-from=' + previous, path, '-o', patch);
  const bytes = statSync(patch).size;
  if (bytes >= size) return artifact;
  const restored = path + '.restored';
  run('zstd', '-q', '-f', '-d', '-M512MB', '--patch-from=' + previous, patch, '-o', restored);
  if (digest(restored) !== artifact.sha256) throw new Error('Delta round-trip failed for ' + name);
  rmSync(restored);
  return { ...artifact, delta: { from, size: bytes, baseSha256: digest(previous), patchSha256: digest(patch) } };
}

type Release = { tagName: string; isDraft: boolean; body: string; assets: { name: string; size: number }[] };

function findAsset(release: Release, suffix: string) {
  const matches = release.assets.filter(asset => asset.name.endsWith(suffix));
  if (matches.length > 1) throw new Error('Ambiguous updater target ' + suffix);
  const asset = matches[0];
  if (asset && (!/^[a-zA-Z0-9][a-zA-Z0-9._-]+$/.test(asset.name) || asset.size > limit)) {
    throw new Error('Invalid release asset');
  }
  return asset?.name;
}

function finalize(dir: string) {
  const config = JSON.parse(readFileSync('apps/desktop/src-tauri/tauri.conf.json', 'utf8'));
  const current = version(config.version);
  const tag = 'v' + current;
  if (process.env.GITHUB_REPOSITORY !== repository) throw new Error('Unexpected release repository');
  const view = (...args: string[]): Release =>
    JSON.parse(run('gh', 'release', 'view', ...args, '--json', 'tagName,isDraft,body,assets'));
  const draft = view(tag);
  const previous = view();
  if (!draft.isDraft || previous.isDraft || draft.tagName !== tag || previous.tagName === tag) {
    throw new Error('Expected a new draft and a previous public release');
  }
  const from = version(previous.tagName.replace(/^v/, ''));
  if (Bun.semver.order(from, current) >= 0) throw new Error('Release must advance the installed version');
  const platforms: Record<string, ReturnType<typeof prepareArtifact>> = {};
  const files: string[] = [];
  const fetchAsset = (ref: string, name: string) =>
    run('gh', 'release', 'download', ref, '--dir', dir, '--pattern', name);

  for (const [target, suffix, alias] of targets) {
    const name = findAsset(draft, suffix);
    if (!name) throw new Error('Missing updater package ' + target);
    fetchAsset(tag, name);
    fetchAsset(tag, name + '.sig');
    const old = findAsset(previous, suffix);
    if (old) fetchAsset(previous.tagName, old);
    const entry = prepareArtifact(dir, name, current, config.plugins.updater.pubkey,
      old ? { name: old, version: from } : undefined);
    if ('delta' in entry) files.push(join(dir, name + '.from-' + from + '.zst'));
    platforms[target] = entry;
    if (alias) platforms[alias] = entry;
    console.log(target, 'delta' in entry ? entry.delta.size : 'full only', entry.size);
  }
  const manifest = join(dir, 'latest.json');
  writeFileSync(manifest, JSON.stringify({ version: current, notes: draft.body, pub_date: new Date().toISOString(), platforms }));
  run('gh', 'release', 'upload', tag, ...files, manifest, '--clobber');
  run('gh', 'release', 'edit', tag, '--draft=false', '--latest');
}

if (import.meta.main) {
  const dir = mkdtempSync(join(tmpdir(), 'lexdistill-release-'));
  try { finalize(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
