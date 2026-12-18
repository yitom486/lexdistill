import type { ToolRegistry } from '@lexdistill/tool-core';
import type { ContentRepository, StudySourceRepository } from '../ports.js';
import { LearningLibraryTool } from './learning-library-tool.js';
import { LibraryProposeTocTool } from './library-propose-toc-tool.js';

/**
 * E4b 文库域工具注册（纯组装）。
 * Registry 生命周期与 fallback 由 Gateway 装配根拥有；`drizzle` 为装配根收窄后的
 * 仓储实例。
 */
export function registerLibraryTools(
  registry: ToolRegistry,
  drizzle: ContentRepository & StudySourceRepository
): void {
  registry.register(new LearningLibraryTool(drizzle));
  registry.register(new LibraryProposeTocTool());
}
