import type { ToolExecutionContext } from '@lexdistill/tool-core';
import { VocabularyExplanationTargetSchema } from '@lexdistill/protocol';
import { BusinessError, err, type Result } from '@lexdistill/shared';
import { VocabularyLearningContextInputSchema, type VocabularyLearningContextInput,
  type VocabularyLearningSubmitInput } from '../contracts.js';
import { consumeLearningTask } from './learning-tasks.js';
import { getVocabularyLearningContext, submitVocabularyLearning, type VocabularyLearningRepo } from './vocabulary-learning-service.js';

interface Generation {
  userId: string;
  input: VocabularyLearningContextInput;
  taskId?: string;
  pending: boolean;
  saved: boolean;
  signal: AbortSignal | undefined;
}

const revoked = () => err(new BusinessError('E_TOOL_REVOKED', '当前学习回合已结束。', 'VALIDATION', false));
const invalid = () => err(new BusinessError('E_TASK_TARGET_INVALID', '词汇任务与当前选择不符。', 'VALIDATION'));

/** One active generation per gateway lane. Only a matching successful submit proves persistence. */
export class VocabularyTurns {
  private readonly active = new Map<string, Generation>();

  constructor(private readonly repo: VocabularyLearningRepo) {}

  async generate(ctx: ToolExecutionContext, raw: unknown,
    send: (instructions: string) => Promise<Result<string, BusinessError>>): Promise<Result<string, BusinessError>> {
    if (ctx.signal?.aborted) return revoked();
    const target = VocabularyExplanationTargetSchema.safeParse(raw);
    if (!target.success) return invalid();
    const { userId, sessionId } = ctx;
    let input: VocabularyLearningContextInput;
    if ('textbookVocabularyId' in target.data) {
      const { textbookVocabularyId } = target.data;
      const found = await this.repo.resolveTextbookWord(userId, textbookVocabularyId);
      if (!found.ok) return found;
      if (!found.value) return invalid();
      const resolved = VocabularyLearningContextInputSchema.safeParse({ ...found.value, textbookVocabularyId });
      if (!resolved.success) return invalid();
      input = resolved.data;
    } else {
      input = target.data;
      const found = await this.repo.getVocabularyById(userId, input.language, input.vocabularyId);
      if (!found.ok) return found;
      if (!found.value) return invalid();
    }
    if (ctx.signal?.aborted) return revoked();
    if (this.active.has(sessionId)) return invalid();
    const state: Generation = { userId, input, pending: false, saved: false, signal: ctx.signal };
    this.active.set(sessionId, state);
    try {
      const result = await send('先调用 vocabulary.learning.context，参数为 ' + JSON.stringify(input) +
        '。解析返回的 JSON，使用 task.taskId 和任务要求调用一次 vocabulary.learning.submit，content 中须含 explanation 和 source="AI"。只在确认提交成功后说明已保存。');
      if (!result.ok || state.saved) return result;
      return err(new BusinessError('E_VOCABULARY_NOT_SAVED', '未收到所选词汇的保存回执，请重试。', 'AGENT_RUNTIME'));
    } finally {
      this.active.delete(sessionId);
      if (state.taskId) consumeLearningTask(state.taskId);
    }
  }

  async read(input: VocabularyLearningContextInput, ctx: ToolExecutionContext) {
    const state = this.active.get(ctx.sessionId);
    const read = async () => {
      if (ctx.signal?.aborted || state?.signal?.aborted) return revoked();
      const result = await getVocabularyLearningContext(this.repo, ctx.userId, input, ctx.sessionId);
      if (ctx.signal?.aborted || state?.signal?.aborted) {
        if (result.ok) consumeLearningTask(result.value.task.taskId);
        return revoked();
      }
      return result;
    };
    if (!state) return read();
    const { language, vocabularyId, textbookVocabularyId } = state.input;
    if (state.pending || state.saved || ctx.userId !== state.userId ||
        input.language !== language || input.vocabularyId !== vocabularyId ||
        input.textbookVocabularyId !== textbookVocabularyId) return invalid();
    state.pending = true;
    try {
      const result = await read();
      if (!result.ok) return result;
      const { taskId } = result.value.task;
      if (state.taskId) consumeLearningTask(state.taskId);
      if (this.active.get(ctx.sessionId) !== state) {
        consumeLearningTask(taskId);
        return invalid();
      }
      state.taskId = taskId;
      return result;
    } finally {
      state.pending = false;
    }
  }

  async submit(input: VocabularyLearningSubmitInput, ctx: ToolExecutionContext) {
    const state = this.active.get(ctx.sessionId);
    if (ctx.signal?.aborted || state?.signal?.aborted) return revoked();
    const save = () => submitVocabularyLearning(this.repo, ctx.userId, ctx.sessionId, input);
    if (!state) return save();
    if (state.pending || state.saved || ctx.userId !== state.userId ||
        !input.content.explanation || input.taskId !== state.taskId) return invalid();
    state.pending = true;
    try {
      const result = await save();
      state.saved = result.ok;
      return result;
    } finally {
      state.pending = false;
    }
  }
}
