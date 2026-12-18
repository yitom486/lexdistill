/**
 * 编译 Gateway 为 Tauri sidecar 独立二进制。
 * 运行：bun scripts/build-sidecar.ts
 * 产物：apps/desktop/src-tauri/binaries/lexdistill-gateway-<target-triple>[.exe]
 * （与 tauri.conf.json `bundle.externalBin` 的 `binaries/lexdistill-gateway` 对应；
 * 运行时由桌面壳经 STUDY_STUDIO_DB / GATEWAY_PORT 环境变量指定库路径与端口）。
 */
import { inlineImportPool } from './inline-import-pool.js';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { preparePdfRuntime } from '../src/infrastructure/pdf-runtime/pdf-runtime-provision.js';

const TRIPLES: Record<string, string> = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
};

const key = `${process.platform}-${process.arch}`;
const triple = TRIPLES[key];
if (!triple) {
  console.error(`unsupported platform for sidecar build: ${key}`);
  process.exit(1);
}

const ext = process.platform === 'win32' ? '.exe' : '';
const outfile = Bun.fileURLToPath(
  new URL(`../../desktop/src-tauri/binaries/lexdistill-gateway-${triple}${ext}`, import.meta.url)
);



await preparePdfRuntime({
  runtimeDir: Bun.fileURLToPath(new URL('../../desktop/src-tauri/resources/pdf-runtime/', import.meta.url)),
});

function toJavaScriptLiteral(value: unknown): string {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function replaceOrThrow(
  contents: string,
  pattern: RegExp,
  replacement: string | (() => string),
  label: string,
): string {
  if (!pattern.test(contents)) {
    throw new Error(`[build-sidecar] 内联补丁未命中预期代码模式：${label}`);
  }
  return typeof replacement === 'function'
    ? contents.replace(pattern, replacement)
    : contents.replace(pattern, () => replacement);
}

/**
 * jsdom -> css-tree 使用 createRequire() 动态加载 data/patch.json。
 * Bun 的 compile 模式无法从这个动态 require 推断资源依赖，导致 sidecar
 * 启动时在虚拟 BUN root 中报 Cannot find module '../data/patch.json'。
 * 构建阶段把该只读依赖内联为 JS 模块，运行时不再依赖 node_modules 文件。
 */
const inlineCssTreePatchPlugin = {
  name: 'inline-css-tree-data-patch',
  setup(build: { onLoad: (options: { filter: RegExp }, callback: (args: { path: string }) => Promise<unknown>) => void }) {
    build.onLoad(
      { filter: /[\\/]jsdom[\\/]lib[\\/]jsdom[\\/]living[\\/]css[\\/]helpers[\\/]computed-style\.js$/ },
      async (args) => {
        const stylesheetPath = join(dirname(args.path), '..', '..', '..', 'browser', 'default-stylesheet.css');
        const stylesheet = await Bun.file(stylesheetPath).text();
        let contents = await Bun.file(args.path).text();
        contents = replaceOrThrow(
          contents,
          /const defaultStyleSheet = fs\.readFileSync\([\s\S]*?\);/,
          `const defaultStyleSheet = ${toJavaScriptLiteral(stylesheet)};`,
          `jsdom defaultStyleSheet (${args.path})`,
        );
        return { contents, loader: 'js' };
      },
    );

    build.onLoad(
      { filter: /[\\/]css-tree[\\/](?:lib[\\/]data-patch\.js|cjs[\\/]data-patch\.cjs)$/ },
      async (args) => {
        const patchPath = join(dirname(args.path), '..', 'data', 'patch.json');
        const patch = await Bun.file(patchPath).json();
        const isCommonJs = /[\\/]cjs[\\/]/.test(args.path);
        return {
          contents: isCommonJs
            ? `module.exports = ${toJavaScriptLiteral(patch)};`
            : `export default ${toJavaScriptLiteral(patch)};`,
          loader: 'js',
        };
      },
    );

    build.onLoad(
      { filter: /[\\/]css-tree[\\/]lib[\\/]data\.js$/ },
      async (args) => {
        let contents = await Bun.file(args.path).text();
        const cssTreeNodeModules = join(dirname(args.path), '..', '..');
        const mdnDataRoot = join(cssTreeNodeModules, 'mdn-data', 'css');
        const dataFiles = [
          ['at-rules', 'mdnAtrules'],
          ['properties', 'mdnProperties'],
          ['syntaxes', 'mdnSyntaxes'],
        ] as const;
        for (const [fileName, variableName] of dataFiles) {
          const json = await Bun.file(join(mdnDataRoot, `${fileName}.json`)).json();
          contents = replaceOrThrow(
            contents,
            new RegExp(`const ${variableName} = require\\('mdn-data/css/${fileName}\\.json'\\);`),
            () => `const ${variableName} = ${toJavaScriptLiteral(json)};`,
            `css-tree ${variableName} (${args.path})`,
          );
        }
        return { contents, loader: 'js' };
      },
    );

    build.onLoad(
      { filter: /[\\/]css-tree[\\/]lib[\\/]version\.js$/ },
      async (args) => {
        const packageJson = await Bun.file(join(dirname(args.path), '..', 'package.json')).json();
        if (
          typeof packageJson !== 'object' ||
          packageJson === null ||
          !('version' in packageJson) ||
          typeof packageJson.version !== 'string' ||
          packageJson.version.trim().length === 0
        ) {
          throw new Error(`[build-sidecar] 无法读取 css-tree 版本号：${args.path}`);
        }
        const version = packageJson.version;
        return { contents: `export const version = ${toJavaScriptLiteral(version)};`, loader: 'js' };
      },
    );
  },
};

/**
 * `@earendil-works/pi-codemode` 运行时默认从 `node_modules` 读 `quickjs-wasi/quickjs.wasm`
 * 并按文件 URL 启动 worker。Bun compile 单文件产物中没有外部 `node_modules`，因此构建期把
 * wasm 字节与独立打包后的 worker 源码内联进 `codemode-wasm.ts`（开发/测试态仍走零开销原路径）。
 */
async function createInlineCodemodePlugin() {
  const gatewayReq = createRequire(import.meta.url);
  const codemodePkg = gatewayReq.resolve('@earendil-works/pi-codemode/package.json');
  const wasmPath = createRequire(codemodePkg).resolve('quickjs-wasi/quickjs.wasm');
  const wasmBase64 = Buffer.from(await Bun.file(wasmPath).bytes()).toString('base64');

  const workerEntry = Bun.fileURLToPath(new URL('../src/runtime/mcp/codemode-worker.ts', import.meta.url));
  const workerBuild = await Bun.build({
    entrypoints: [workerEntry],
    target: 'bun',
    format: 'esm',
    minify: true,
  });
  if (!workerBuild.success) {
    for (const log of workerBuild.logs) console.error(log);
    throw new Error('Failed to bundle pi-codemode worker for sidecar');
  }
  const workerCode = await workerBuild.outputs[0]!.text();
  const workerDataUrl = `data:text/javascript;base64,${Buffer.from(workerCode, 'utf8').toString('base64')}`;

  let codemodePatched = false;

  return {
    wasPatched: () => codemodePatched,
    plugin: {
      name: 'inline-pi-codemode-assets',
      setup(build: { onLoad: (options: { filter: RegExp }, callback: () => Promise<unknown>) => void }) {
        build.onLoad(
          { filter: /[\\/]runtime[\\/]mcp[\\/]codemode-wasm\.(?:ts|js)$/ },
          async () => {
            codemodePatched = true;
            return {
              contents: [
                `const WASM_BASE64 = ${toJavaScriptLiteral(wasmBase64)};`,
                `const WORKER_URL = new URL(${toJavaScriptLiteral(workerDataUrl)});`,
                `let compiledModule: Promise<WebAssembly.Module> | undefined;`,
                `export function resolveBundledCodemodeRuntime() {`,
                `  if (!compiledModule) {`,
                `    compiledModule = WebAssembly.compile(Buffer.from(WASM_BASE64, 'base64'));`,
                `  }`,
                `  return { wasm: compiledModule, workerUrl: WORKER_URL };`,
                `}`,
              ].join('\n'),
              loader: 'ts',
            };
          },
        );
      },
    },
  };
}

const inlineCodemode = await createInlineCodemodePlugin();
const pool = inlineImportPool();

const result = await Bun.build({
  entrypoints: [
    Bun.fileURLToPath(new URL('../src/sidecar.ts', import.meta.url)),
    createRequire(import.meta.url).resolve('jsdom/lib/jsdom/living/xhr/xhr-sync-worker.js'),
  ],
  plugins: [inlineCssTreePatchPlugin, inlineCodemode.plugin, pool.plugin],
  define: { __LEXDISTILL_BUNDLED_ENGINE__: 'true' },
  // jsdom resolves ./xhr-sync-worker.js relative to the compiled entry point.
  naming: { entry: '[name].[ext]' },
  compile: { outfile },
  minify: true,
  keepNames: true,
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
if (!pool.wasEmbedded()) throw new Error('AgentPools 原生扩展未打包。');
if (!inlineCodemode.wasPatched()) {
  console.error('[build-sidecar] codemode-wasm 模块未被内联插件命中，拒绝产出失效 sidecar');
  process.exit(1);
}
console.log(`lexdistill-gateway sidecar built: ${outfile}`);
