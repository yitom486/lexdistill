import { copyFileSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { bundleFiles, type Platform } from './release-plan';

export function collect(source: string, dest: string, version: string, platform: Platform) {
  const expected = new Set(bundleFiles(version, platform));
  const copy: [string, string][] = [];
  for (const file of readdirSync(source, { recursive: true, encoding: "utf8" })) {
    const path = join(source, file);
    const stat = lstatSync(path);
    if (stat.isDirectory()) continue;
    // The macOS CLI emits a product-only updater name. Version its release asset as before.
    const name = basename(file).replace(/^LexDistill\.app\.tar\.gz(\.sig)?$/, 'LexDistill_' + version + '_aarch64.app.tar.gz$1');
    if (!stat.isFile() || !stat.size || !expected.delete(name)) throw new Error('Unexpected file ' + file);
    copy.push([path, join(dest, name)]);
  }
  if (expected.size) throw new Error('Missing build files ' + [...expected].join(', '));
  mkdirSync(dest);
  for (const [path, output] of copy) copyFileSync(path, output);
}

if (import.meta.main) {
  collect('release-bundle', 'release-input', process.env.RELEASE_TAG!.slice(1), process.env.RELEASE_PLATFORM as Platform);
}
