import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { collect } from './collect-release';
import { bundleFiles, platforms } from './release-plan';
import { missingUploads, prepareArtifact, verifyPackages } from './updater-release';

const temp: string[] = [];
const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), 'lex-release-test-'));
  temp.push(root);
  return root;
};
afterEach(() => { for (const path of temp.splice(0)) rmSync(path, { recursive: true, force: true }); });

test('collects the native macOS app archive and rejects duplicate or missing installer files', () => {
  const dir = fresh(), output = join(dir, 'out'), source = join(dir, 'bundle');
  mkdirSync(join(source, 'macos'), { recursive: true });
  const expected = bundleFiles('1.2.3', 'macos');
  for (const name of expected) writeFileSync(join(source, 'macos', name.replace('_1.2.3_aarch64.app', '.app')), 'app');
  collect(source, output, '1.2.3', 'macos');
  expect(readdirSync(output).sort()).toEqual(expected.sort());
  expect(() => collect(source, join(dir,'linux'), '1.2.3', 'linux')).toThrow();
  writeFileSync(join(source, expected[0]!), 'duplicate');
  expect(() => collect(source, join(dir,'twice'), '1.2.3', 'macos')).toThrow();
  expect(existsSync(join(dir,'twice'))).toBe(false);
});

test.skipIf(!Bun.which('minisign') || !Bun.which('zstd'))('real signatures bind each installer and version, and patches round-trip', () => {
  const dir = fresh(), version = '1.2.3', old = '1.2.2';
  const secret = join(dir,'key'), pub = join(dir,'pub');
  const mini = (...args: string[]) => execFileSync('minisign', args, { stdio: 'pipe' });
  mini('-G', '-W', '-p', pub, '-s', secret);
  const key = readFileSync(pub).toString('base64');
  const data = crypto.getRandomValues(new Uint8Array(32768));
  for (const platform of platforms) {
    for (const name of bundleFiles(version, platform)) {
      if (name.endsWith('.sig')) continue;
      const path = join(dir, name);
      writeFileSync(path, Buffer.concat([data, Buffer.from(name)]));
      writeFileSync(join(dir,name.replace(version,old)), data);
      if (name.endsWith('.dmg')) continue;
      mini('-S','-s',secret,'-m',path,'-t','timestamp:1\tfile:' + name + '\tversion:' + version);
      writeFileSync(path + '.sig', readFileSync(path + '.minisig').toString('base64'));
    }
  }
  const previous = { tagName: 'v' + old, isDraft: false, isPrerelease: false, body: '',
    assets: platforms.flatMap(p => bundleFiles(old, p).map(name => ({name, size: data.length, state: 'uploaded', id: name}))) };
  const { entries, patches } = verifyPackages(dir, version, key, [...platforms], previous);
  expect(patches.length).toBe(5);
  expect(entries['darwin-aarch64']).toBe(entries['darwin-aarch64-app']);
  expect(entries['windows-x86_64']).toBe(entries['windows-x86_64-nsis']);
  expect(entries['linux-x86_64']).toBe(entries['linux-x86_64-deb']);
  const [name] = bundleFiles(version, 'linux');
  expect(() => prepareArtifact(dir, name!, old, key)).toThrow('version');
  const wrong = 'wrong.deb';
  for (const suffix of ['', '.sig']) writeFileSync(join(dir,wrong+suffix), readFileSync(join(dir,name!+suffix)));
  expect(() => prepareArtifact(dir, wrong, version, key)).toThrow('filename');
  writeFileSync(join(dir, name!), 'tampered');
  expect(() => prepareArtifact(dir, name!, version, key)).toThrow();
});

test('an interrupted upload can resume identical files without replacing published bytes', () => {
  const server = fresh(), local = fresh();
  const staged = join(local, 'example.deb');
  writeFileSync(staged, 'same');
  writeFileSync(join(server, 'example.deb'), 'same');
  expect(missingUploads([staged], [], server)).toEqual([staged]);
  expect(missingUploads([staged], ['example.deb'], server)).toEqual([]);
  writeFileSync(staged, 'different');
  expect(() => missingUploads([staged], ['example.deb'], server)).toThrow('Refusing to replace');
});
