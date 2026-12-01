import type { CodemodeSandboxOptions } from '@earendil-works/pi-codemode';

/**
 * 默认运行态使用 pi-codemode 内置的路径探测；
 * `scripts/build-sidecar.ts` 编译单文件可执行包时替换本模块，直接注入内嵌 WASM 与 worker 入口。
 */
export function resolveBundledCodemodeRuntime(): Pick<CodemodeSandboxOptions, 'wasm' | 'workerUrl'> {
  return {};
}
