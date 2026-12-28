/**
 * M2-1 适配器聚合出口（ACP-only；一律具名，禁 `export *`）。
 */
// Phase 1：ACP 适配器（网关按 runtime 选用；Approval/中断语义见文件头）。
export { AcpAdapter, AcpAgentSession, resolveAgentFirstMessage } from './acp/acp-adapter.js';
export type { AcpAdapterOptions, AcpClientLike, AcpSessionHandleLike, AcpPromptContentBlockLike } from './acp/acp-adapter.js';
