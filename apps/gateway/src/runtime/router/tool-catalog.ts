/**
 * 选择新会话可见的工具，具体工具仍由各业务模块注册并校验权限。
 * 固定任务按预设选取，普通回合按意图与提示词选取，缺失工具由 turn-handlers 报告。
 * 教材的 MCP 目录由 modules/library/mcp/textbook-mcp-catalog.ts 维护。
 */
export const BASE_TOOLS = [
  'learning.content',
  'learning.plan',
  'learning.curriculum',
  'learning.library',
  'dictionary.lookup',
] as const;

export const READ_BY_INTENT: Record<string, string[]> = {
  FREE_COACH: ['flashcards.drafts_list', 'mistakes.list', 'flashcards.due', 'flashcards.render', 'learning.encounters', 'vocabulary.learning.context'],
  EXPLAIN: ['mistakes.list', 'flashcards.render'],
  GENERATE_QUIZ: ['mistakes.list'],
  GRADE: ['mistakes.list'],
  REVIEW_MISTAKES: ['mistakes.list'],
};

// These operations never enter the read sandbox. The live turn authorizes each invocation.
export const COACH_ACTIONS = [
  'learning.assess', 'learning.check_cloze', 'learning.news', 'learning.progress', 'learning.complete_step', 'mistakes.resolve', 'vocabulary.learning.submit',
  'flashcards.review', 'flashcards.collect', 'flashcards.anki_push', 'flashcards.apkg_analyze',
  'flashcards.draft_propose', 'flashcards.draft_accept', 'flashcards.draft_dismiss',
  'ui.navigate', 'ui.present',
] as const;

export const READ_BY_HINT: Array<{ pattern: RegExp; tools: string[] }> = [
  { pattern: /复习|到期|今日.*练|抽查/, tools: ['flashcards.due'] },
  { pattern: /错题|错了|回炉|薄弱/, tools: ['mistakes.list'] },
  { pattern: /查词|什么意思|怎么读/, tools: ['dictionary.lookup'] },
  { pattern: /见过|眼熟|老是忘|总见到|还没记/, tools: ['learning.encounters'] },
  { pattern: /讲透|精学|学透|AI讲解|生成讲解/, tools: ['vocabulary.learning.context'] },
];

/**
 * 词汇讲解固定任务集（canonical；`apps/web` 的 useWordTutor 照单发送，
 * 共享的 `dictionary.lookup` 即“多 agent 共用同一工具”的实例）。
 */
export const VOCABULARY_EXPLAIN_TOOLS = [
  'vocabulary.learning.context',
  'vocabulary.learning.submit',
  'dictionary.lookup',
] as const;

/** 固定任务显式集：出题任务（generation.*）由 question-generation/runner 自带隔离执行器，不进本表。 */
export const TASK_TOOL_PRESETS: Record<string, readonly string[]> = {
  'vocabulary.explain': VOCABULARY_EXPLAIN_TOOLS,
};

/** 任务 id 解析：命中返回显式集副本；未知/缺席返回 undefined（调用方回退提示词路径）。 */
export function resolveTaskTools(task?: string | undefined): string[] | undefined {
  if (!task || !Object.hasOwn(TASK_TOOL_PRESETS, task)) return undefined;
  const preset = TASK_TOOL_PRESETS[task];
  return preset ? [...preset] : undefined;
}

export interface SessionToolsInput {
  intent?: string | undefined;
  userPrompt: string;
  /** 固定任务 id：命中 TASK_TOOL_PRESETS 直接采用，不走意图/提示词。 */
  task?: string | undefined;
}

/** 单一解析入口：任务显式集优先，否则意图 + 提示词子集。 */
export function resolveSessionTools(input: SessionToolsInput): string[] {
  const taskTools = resolveTaskTools(input.task);
  if (taskTools) return taskTools;
  const prompt = input.userPrompt || '';
  const intent = input.intent || '';
  const picked: string[] = [...BASE_TOOLS];
  const push = (names: readonly string[]) => {
    for (const name of names) {
      if (!picked.includes(name)) picked.push(name);
    }
  };
  const reads = Object.hasOwn(READ_BY_INTENT, intent) ? READ_BY_INTENT[intent] : READ_BY_INTENT['FREE_COACH'];
  push(reads ?? []);
  for (const { pattern, tools } of READ_BY_HINT) {
    if (pattern.test(prompt)) push(tools);
  }
  return picked;
}
