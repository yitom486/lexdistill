import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { deltaBase, extendsDesktopFeed, bundleFiles, platforms as systems, releasePlan, stableVersion, type Platform } from './release-plan';
import { copyFileSync, mkdirSync, lstatSync, readdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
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

export function prepareArtifact(dir: string, name: string, current: string, publicKey: string,
  base?: { name: string; version: string }) {
  const path = join(dir, name);
  const size = statSync(path).size;
  if (!size || size > limit) throw new Error('Invalid updater package size');
  const signature = readFileSync(path + '.sig', 'utf8').trim();
  const decoded = Buffer.from(signature, 'base64').toString();
  const trusted = decoded.split('\n').find(line => line.startsWith('trusted comment:'));
  if (!trusted?.split('\t').includes('version:' + stableVersion(current))) {
    throw new Error('Missing or mismatched signed version for ' + name);
  }
  const file = trusted.split('\t').find(field => field.startsWith('file:'))?.slice(5);
  const macArchive = name === 'LexDistill_' + current + '_aarch64.app.tar.gz';
  if (file !== name && !(macArchive && file === 'LexDistill.app.tar.gz'))
    throw new Error('Signed filename does not match ' + name);
  const key = Buffer.from(publicKey, 'base64').toString().trim().split('\n').at(-1)!;
  writeFileSync(path + '.minisig', decoded);
  run('minisign', '-Vm', path, '-P', key, '-x', path + '.minisig');
  const url = 'https://github.com/' + repository + '/releases/download/v' + current + '/' + name;
  const artifact = { url, signature, size, sha256: digest(path) };
  if (!base) return artifact;

  const from = stableVersion(base.version);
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

type Release = {
  tagName: string; isDraft: boolean; isPrerelease: boolean; body: string;
  assets: { name: string; size: number; state: string; id: string }[];
};

function view(tag: string): Release {
  return JSON.parse(run('gh', 'release', 'view', tag, '--json', 'tagName,isDraft,isPrerelease,body,assets'));
}

function identity(release: Release) {
  return JSON.stringify([release.tagName, release.isDraft, release.isPrerelease, release.body,
    release.assets.map(a => [a.id, a.name, a.size, a.state]).sort()]);
}

function latest() {
  return stableVersion(run('gh', 'api', 'repos/' + repository + '/releases/latest', '--jq', '.tag_name').replace(/^v/, ''));
}

function checkFile(path: string) {
  const file = lstatSync(path);
  if (!file.isFile() || !file.size || file.size > limit) throw new Error('Invalid release asset ' + path);
}

export function verifyPackages(dir: string, current: string, key: string, ready: Platform[],
  previous?: Release, fetchBase?: (name: string) => void) {
  const entries: Record<string, ReturnType<typeof prepareArtifact>> = {};
  const patches: string[] = [];
  for (const system of ready) {
    const files = bundleFiles(current, system);
    for (const file of files) checkFile(join(dir, file));
    for (const [target, suffix, alias] of targets) {
      const name = files.find(file => file.endsWith(suffix));
      if (!name) continue;
      const from = previous?.tagName.slice(1);
      const base = from && bundleFiles(from, system).find(file => file.endsWith(suffix));
      const old = base && previous?.assets.some(asset => asset.name === base && asset.size <= limit) ? base : undefined;
      if (old) fetchBase?.(old);
      const entry = prepareArtifact(dir, name, current, key, old && from ? { name: old, version: from } : undefined);
      if ('delta' in entry) patches.push(join(dir, name + '.from-' + from + '.zst'));
      entries[target] = entry;
      if (alias) entries[alias] = entry;
      console.log('Verified', target, entry.sha256);
    }
  }
  return { entries, patches };
}

// Resume an interrupted upload only when the existing file is byte-identical.
export function missingUploads(files: string[], remote: string[], dir: string) {
  return files.filter(file => {
    const name = basename(file);
    if (!remote.includes(name)) return true;
    if (digest(file) !== digest(join(dir, name))) throw new Error('Refusing to replace ' + name);
    return false;
  });
}

function finalize(dir: string) {
  const { RELEASE_TAG: tag, RELEASE_SHA: sha, RELEASE_MODE: mode, RELEASE_PLATFORM: platform } = process.env;
  if (process.env.GITHUB_REPOSITORY !== repository || !tag || !sha || !/^[a-f0-9]{40}$/.test(sha))
    throw new Error('Release identity missing');
  const current = stableVersion(tag.replace(/^v/, ''));
  if (tag !== 'v' + current || run('git', 'rev-parse', 'refs/tags/' + tag + '^{commit}') !== sha)
    throw new Error('Release tag changed');
  const config = JSON.parse(run('git', 'show', sha + ':apps/desktop/src-tauri/tauri.conf.json'));
  if (config.version !== current) throw new Error('Version mismatch');
  if (!['verify', 'resume', 'build'].includes(mode ?? '')) throw new Error('Invalid release operation');
  const write = mode !== 'verify';
  const notes = run('git', 'show', sha + ':CHANGELOG.md').split(/^## /m).find(part => part.startsWith('[' + current + ']'));
  if (!notes) throw new Error('No release notes for tag');
  const body = '## ' + notes.trim();
  const marker = '<!-- lexdistill-partial ' + sha + ' -->';
  const latestVersion = latest();
  const tags = run('gh', 'api', '--paginate', 'repos/' + repository + '/releases', '--jq', '.[].tag_name').split('\n');
  const existing = tags.includes(tag) ? view(tag) : undefined;
  if (existing && (existing.tagName !== tag || existing.isPrerelease)) throw new Error('Unexpected release');
  const from = deltaBase(current, latestVersion, existing?.body ?? '');
  const assets = existing?.assets ?? [];
  const remoteDir = join(dir, 'remote');
  mkdirSync(remoteDir);
  const remote = assets.map(a => a.name);
  const known = systems.flatMap(p => bundleFiles(current, p));
  const metadata = new Set(['latest.json', ...known.filter(n => !n.endsWith('.sig') && !n.endsWith('.dmg'))
    .map(n => n + '.from-' + from + '.zst')]);
  const names = remote.filter(n => !metadata.has(n));
  const staged: string[] = [];
  if (mode === 'build') {
    if (!systems.includes(platform as Platform)) throw new Error('Invalid platform');
    const expected = bundleFiles(current, platform as Platform);
    const actual = readdirSync('release-input');
    if (actual.length !== expected.length || !expected.every(name => actual.includes(name))) throw new Error('Unexpected build output');
    for (const name of expected) {
      const input = join('release-input', name);
      checkFile(input);
      staged.push(input);
      if (!names.includes(name)) names.push(name);
    }
  }
  const plan = releasePlan({ version: current, latest: latestVersion, live: !!existing && !existing.isDraft,
    managed: existing?.body.includes(marker) ?? false, names });
  for (const asset of assets) {
    if (asset.state !== 'uploaded' || !asset.size || asset.size > limit || (!plan.promote && metadata.has(asset.name)))
      throw new Error('Invalid remote file');
    run('gh', 'release', 'download', tag, '--dir', remoteDir, '--pattern', asset.name);
    if (!metadata.has(asset.name)) copyFileSync(join(remoteDir, asset.name), join(dir, asset.name));
  }
  const incoming = missingUploads(staged, remote, remoteDir);
  for (const path of incoming) copyFileSync(path, join(dir, basename(path)));
  const { entries, patches } = verifyPackages(dir, current, config.plugins.updater.pubkey, plan.ready,
    plan.promote ? view('v' + from) : undefined,
    name => run('gh', 'release', 'download', 'v' + from, '--dir', dir, '--pattern', name));
  let extension: string | undefined;
  if (plan.promote) {
    const manifest = join(dir, 'latest.json');
    const pub_date = run('git', 'show', '-s', '--format=%cI', sha);
    const feed = { version: current, notes: body, pub_date, platforms: entries };
    writeFileSync(manifest, JSON.stringify(feed));
    if (current === latestVersion && remote.includes('latest.json') &&
        extendsDesktopFeed(readFileSync(join(remoteDir, 'latest.json'), 'utf8'), feed)) {
      extension = manifest;
    } else {
      patches.push(manifest);
    }
  }
  const generated = missingUploads(patches, remote, remoteDir);
  if (extension) patches.push(extension);
  if (remote.some(n => metadata.has(n) && !patches.some(p => basename(p) === n))) throw new Error('Unexpected release metadata');
  console.log(write ? 'Publish' : 'Dry run', tag, plan.ready.join(', '), 'promote:', plan.promote);
  if (!write) return;

  // Build jobs never share write access. Only the serialized publisher mutates the release.
  if (latest() !== latestVersion || (existing && identity(view(tag)) !== identity(existing)))
    throw new Error('Remote release changed during verification');
  const notePath = join(dir, 'notes.md');
  const missing = systems.filter(p => !plan.ready.includes(p));
  const status = plan.promote
    ? 'Windows 和 Linux 已开放自动更新。macOS 暂无本版安装包。'
    : '自动更新仍指向上一版本。';
  const info = missing.length
    ? marker + '\n<!-- lexdistill-delta-base v' + from + ' -->\n\n**当前可下载平台** ' + plan.ready.join('、') +
      '。尚未发布 ' + missing.join('、') + '。' + status + '\n\n'
    : '';
  writeFileSync(notePath, info + body);
  if (!existing) run('gh', 'release', 'create', tag, '--verify-tag', '--draft', '--title', 'LexDistill ' + tag, '-F', notePath);
  if (incoming.length) run('gh', 'release', 'upload', tag, ...incoming);
  if (generated.length) run('gh', 'release', 'upload', tag, ...generated);
  if (extension) run('gh', 'release', 'upload', tag, extension, '--clobber');
  run('gh', 'release', 'edit', tag, '--draft=false', '--latest=' + plan.promote, '-F', notePath);
}

if (import.meta.main) {
  const dir = mkdtempSync(join(tmpdir(), 'lexdistill-release-'));
  try { finalize(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
