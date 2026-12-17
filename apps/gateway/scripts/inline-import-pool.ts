import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import type { BunPlugin } from 'bun';

// Bun can embed a literal .node import in a standalone binary. The npm loader
// normally resolves that path dynamically from its platform dependency.
export function inlineImportPool() {
  const resolve = createRequire(import.meta.url);
  const entry = resolve.resolve('agentpools');
  const fromPool = createRequire(entry);
  const manifest = fromPool('./package.json');
  const pinned = resolve('../package.json').dependencies.agentpools;
  const suffix =
    process.platform === 'darwin'
      ? 'darwin-' + process.arch
      : process.platform === 'win32'
        ? 'win32-x64-msvc'
        : 'linux-' + process.arch + '-gnu';
  const dependency = 'agentpools-' + suffix;
  const platform = fromPool(dependency + '/package.json');
  const filename = 'agentpools.' + suffix + '.node';
  if (
    manifest.name !== 'agentpools' ||
    manifest.version !== pinned ||
    manifest.optionalDependencies?.[dependency] !== pinned ||
    platform.version !== pinned ||
    platform.name !== dependency ||
    platform.main !== filename
  ) {
    throw new Error('AgentPools 主包与当前平台的扩展、版本不匹配。');
  }
  const binary = fromPool.resolve(dependency + '/' + filename);
  let embedded = false;
  const plugin: BunPlugin = {
    name: 'inline-import-pool',
    setup(build) {
      build.onLoad({ filter: /[\\/]agentpools[\\/]index\.js$/ }, ({ path }) => {
        if (path !== entry) return;
        const source = readFileSync(path, 'utf8');
        const anchor = 'const native = loadNative()';
        if (source.split(anchor).length !== 2) throw new Error('AgentPools 加载器变更，需重新核对随包扩展。');
        embedded = true;
        return {
          loader: 'js',
          contents: source.replace(anchor, () => 'const native = require(' + JSON.stringify(binary) + ')'),
        };
      });
    },
  };
  return { plugin, wasEmbedded: () => embedded };
}
