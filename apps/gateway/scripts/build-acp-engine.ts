import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';

// Build a separate candidate. Never overwrite a running desktop installation.
const output = process.argv[2];
if (!output) throw new Error('请提供新的引擎输出目录。');
const dir = resolve(output);
const entry = createRequire(import.meta.url).resolve('@yitom/acp-client/sidecar');
const manifest = z.object({ name: z.literal('@yitom/acp-client'), version: z.string() })
  .parse(JSON.parse(await readFile(join(dirname(entry), '..', 'package.json'), 'utf8')));
const dependency = z.object({ dependencies: z.object({ '@yitom/acp-client': z.string() }) })
  .parse(await Bun.file(new URL('../package.json', import.meta.url)).json()).dependencies['@yitom/acp-client'];
if (manifest.version !== dependency) throw new Error('ACP 引擎版本与网关锁定版本不一致。');
await mkdir(dir);
const name = process.platform === 'win32' ? 'acp-engine.exe' : 'acp-engine';
const executable = join(dir, name);
execFileSync(process.execPath, ['build', entry, '--compile', '--outfile', executable], { stdio: 'inherit' });
const sha256 = new Bun.CryptoHasher('sha256').update(await Bun.file(executable).bytes()).digest('hex');
await writeFile(join(dir, 'engine.json'), JSON.stringify({ ...manifest, executable: name,
  platform: process.platform, arch: process.arch, sha256 }, null, 2) + '\n', { flag: 'wx' });
