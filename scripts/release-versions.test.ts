import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { version } from '../package.json';

for (const app of ['desktop', 'mobile']) {
  test(`${app} release metadata agrees with the workspace and Cargo lock`, () => {
    const root = join(import.meta.dir, '..', 'apps', app);
    const read = (file: string) => readFileSync(join(root, file), 'utf8');
    const name = `lexdistill-${app}`;
    expect(JSON.parse(read('package.json'))).toMatchObject({ version });
    expect(JSON.parse(read('src-tauri/tauri.conf.json'))).toMatchObject({ version });
    expect(Bun.TOML.parse(read('src-tauri/Cargo.toml'))).toMatchObject({ package: { name, version } });
    expect(Bun.TOML.parse(read('src-tauri/Cargo.lock'))).toMatchObject({
      package: expect.arrayContaining([expect.objectContaining({ name, version })]),
    });
  });
}
