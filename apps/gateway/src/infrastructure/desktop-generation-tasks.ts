import { z } from 'zod';
import {
  GenerationTaskSnapshotSchema,
  GenerationRunStateSchema,
  type CreateGenerationTask,
  type GenerationBinding,
  type GenerationRunLimits,
  type GenerationRunState,
} from '@lexdistill/protocol';
import { BusinessError } from '@lexdistill/shared';
import { desktopOwner as userId } from './desktop-owner.js';

type Create = Pick<CreateGenerationTask, 'config' | 'blueprint' | 'objective'> &
  Omit<GenerationBinding, 'userId'> & { expiresAt: string; runLimits: GenerationRunLimits };
type End = 'CANCELLED' | 'COMPLETED';
type Query =
  | ({ kind: 'create' } & Create)
  | { kind: 'snapshot' | 'start' | 'cancel'; taskId: string }
  | ({ kind: 'state' } & Omit<GenerationRunState, 'status'>)
  | ({ kind: 'finish'; status: End } & Omit<GenerationBinding, 'userId'>)
  | { kind: 'recover'; taskIds: string[] };
export type GenerationTasksRequest = { operation: 'studyGenerationTasks'; userId: string; query: Query };

const unavailable = () =>
  new BusinessError('E_GENERATION_STORAGE', '无法核实本机任务状态，请刷新任务列表。', 'DATABASE', true);
export function createDesktopGenerationTasks(send: (input: GenerationTasksRequest) => Promise<unknown>) {
  async function run(query: Query) {
    const raw = await send({ operation: 'studyGenerationTasks', userId, query });
    const failure = z.object({ error: z.string() }).strict().safeParse(raw);
    if (failure.success) {
      switch (failure.data.error) {
        case 'missing':
          throw new BusinessError('E_GENERATION_SCOPE', '出题任务不属于当前学员或会话。', 'SECURITY');
        case 'invalid':
          throw new BusinessError('E_GENERATION_CONFIG', '请核对任务配置、有效期及教材章节。', 'VALIDATION');
        case 'stale':
          throw query.kind === 'create'
            ? new BusinessError(
                'E_IDEMPOTENCY_CONFLICT',
                '已有任务的身份、配置和有效期不能替换。',
                'VALIDATION'
              )
            : new BusinessError('E_GENERATION_INACTIVE', '任务已结束或状态已变化。', 'VALIDATION');
        default:
          throw unavailable();
      }
    }
    const parsed = z
      .object({ operation: z.literal('studyGenerationTasks'), userId: z.literal(userId), data: z.unknown() })
      .strict()
      .safeParse(raw);
    if (!parsed.success) throw unavailable();
    return parsed.data.data;
  }

  return {
    async create(
      { userId: owner, ...binding }: GenerationBinding,
      parsed: CreateGenerationTask,
      expiresAt: string,
      runLimits: GenerationRunLimits
    ) {
      if (owner !== userId || parsed.userId !== userId) throw unavailable();
      const data = await run({
        kind: 'create',
        ...binding,
        expiresAt,
        runLimits,
        config: parsed.config,
        blueprint: parsed.blueprint,
        objective: parsed.objective,
      });
      const row = GenerationTaskSnapshotSchema.shape.binding.safeParse(data);
      if (
        !row.success ||
        row.data.userId !== owner ||
        row.data.taskId !== binding.taskId ||
        row.data.turnId !== binding.turnId ||
        row.data.sessionId !== binding.sessionId
      )
        throw unavailable();
      return row.data;
    },
    async task(taskId: string, kind: 'snapshot' | 'start' | 'cancel') {
      const row = GenerationTaskSnapshotSchema.safeParse(await run({ kind, taskId }));
      if (
        !row.success ||
        row.data.binding.taskId !== taskId ||
        row.data.binding.userId !== userId ||
        (kind === 'cancel' && row.data.status === 'ACTIVE')
      )
        throw unavailable();
      return row.data;
    },
    async state(taskId: string, running: boolean, last: GenerationRunState['last']) {
      const row = GenerationRunStateSchema.safeParse(await run({ kind: 'state', taskId, running, last }));
      if (!row.success || row.data.taskId !== taskId || row.data.running !== running) throw unavailable();
      return row.data;
    },
    async finish({ userId: owner, ...binding }: GenerationBinding, status: End) {
      if (owner !== userId) throw unavailable();
      const row = z
        .object({ taskId: z.literal(binding.taskId), status: z.literal(status) })
        .strict()
        .safeParse(await run({ kind: 'finish', ...binding, status }));
      if (!row.success) throw unavailable();
    },
    async recover(taskIds: string[]) {
      const row = z
        .object({ recovered: z.array(z.string()) })
        .strict()
        .safeParse(await run({ kind: 'recover', taskIds }));
      if (
        !row.success ||
        new Set(row.data.recovered).size !== row.data.recovered.length ||
        row.data.recovered.some((id) => !taskIds.includes(id))
      )
        throw unavailable();
      return row.data.recovered;
    },
  };
}
