import { and, eq, lte } from 'drizzle-orm';
import type { AgentAdapter, AgentImageAttachment } from '@lexdistill/agent-runtime';
import {
  AssessmentModelStatusSchema, type AssessmentModel, type AssessmentModelRequest, type AssessmentModelStatus,
} from '@lexdistill/protocol';
import { assessmentModelRequests as requests } from '@lexdistill/storage-sqlite';
import { BusinessError, nowIso } from '@lexdistill/shared';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { runIsolatedText } from '../../../infrastructure/acp/isolated-text.js';
import { MODEL_REQUEST_LIMIT_MS } from '../../../infrastructure/acp/text-limits.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { invalid, type Scope } from './item-versions.js';

type Action = AssessmentModelStatus['action'];
export interface AssessmentModelHost {
  select: (model: AssessmentModel,signal?:AbortSignal) => Promise<AgentAdapter>;
  signal: AbortSignal;
}
interface Task<T> {
  input: AssessmentModelRequest;
  action: Action;
  onReserved?: () => void;
  attachments?: () => AgentImageAttachment[];
  prepare: () => { systemPrompt: string; message: string };
  accept: (text: string) => T;
  replay?: (receipt: string) => T;
}

const owner = (s: Scope) => and(eq(requests.userId, s.userId), eq(requests.language, s.language));
const byId = (s: Scope, id: string) => and(owner(s), eq(requests.requestId, id));
const deadline = () => new Date(Date.now() - MODEL_REQUEST_LIMIT_MS).toISOString();

export function effectiveStatus(row: { status: string; startedAt: string }) {
  return row.status === 'running' && row.startedAt <= deadline() ? 'unconfirmed' : row.status;
}

export function modelStatus(deps: RepoDeps, scope: Scope, requestId: string): AssessmentModelStatus {
  const row = deps.db.select().from(requests).where(byId(scope, requestId)).get();
  if (!row) throw new BusinessError('E_REQUEST_MISSING', '当前学员和语种下未找到该请求。', 'LEARNER_STATE');
  return AssessmentModelStatusSchema.parse({
    requestId, action: row.action, startedAt: row.startedAt, finishedAt: row.finishedAt,
    status: effectiveStatus(row),
  });
}

function reserve<T>(deps: RepoDeps, scope: Scope, task: Task<T>) {
  const { action, input } = task;
  const { requestId, token, model } = input;
  const requestHash = evidenceHash('assessment-v1', scope.userId, scope.language, action, input);
  return deps.sqlite.transaction(() => {
    const previous = deps.db.select().from(requests).where(byId(scope, requestId)).get();
    if (previous) {
      if (previous.requestHash !== requestHash) invalid('请求身份已被使用，不能更改原请求。');
      if (previous.status === 'completed' && previous.resultJson && task.replay) {
        return { replay: true as const, result: task.replay(previous.resultJson) };
      }
      invalid('该模型请求已登记，不会自动重发。请核对处理状态。');
    }
    const prompt = task.prepare();
    const running = and(owner(scope), eq(requests.action, action), eq(requests.status, 'running'));
    // A previous process may have crashed. Never replay the old id or present it as cancelled.
    deps.db.update(requests).set({ status: 'unconfirmed', finishedAt: nowIso() })
      .where(and(running, lte(requests.startedAt, deadline()))).run();
    if (deps.db.select({ id: requests.requestId }).from(requests).where(running).get()) invalid('已有同类任务执行中，请等待完成或核对请求状态。');
    deps.db.insert(requests).values({ ...scope, requestId, action, requestHash, token, ...model,
      status: 'running', startedAt: nowIso() }).run();
    task.onReserved?.();
    return { replay: false as const, prompt };
  }).immediate();
}

export async function modelTask<T>(deps: RepoDeps, scope: Scope, host: AssessmentModelHost, task: Task<T>): Promise<T> {
  const { model, requestId } = task.input;
  const work = reserve(deps, scope, task);
  if (work.replay) return work.result;
  const current = and(byId(scope, requestId), eq(requests.status, 'running'));
  const validate = () => {
    if (host.signal.aborted) throw new BusinessError('E_TEXT_CANCELLED', '本次请求已取消。', 'AGENT_RUNTIME');
    if (JSON.stringify(task.prepare()) !== JSON.stringify(work.prompt)) invalid('输入已经变化，未采用本次结果。');
  };
  try {
    const output = await runIsolatedText({
      ...(task.attachments ? { attachments: task.attachments() } : {}),
      ...work.prompt, userId: scope.userId, select: signal => host.select(model,signal), signal: host.signal,
      model: model.modelId, effort: model.effort ?? undefined, beforeSend: validate,
    });
    return deps.sqlite.transaction(() => {
      validate();
      const result = task.accept(output);
      const updated = deps.db.update(requests).set({
        status: 'completed', finishedAt: nowIso(), resultJson: task.replay ? JSON.stringify(result) : null,
      }).where(current).returning({ id: requests.requestId }).get();
      if (updated?.id !== requestId) invalid('请求已过期，未保存本次结果。');
      return result;
    }).immediate();
  } catch (e) {
    const code = e instanceof BusinessError ? e.code : '';
    const status = code === 'E_TEXT_CANCELLED' ? 'cancelled'
      : ['E_TEXT_STOP_UNCONFIRMED','E_TEXT_CLEANUP'].includes(code) ? 'unconfirmed' : 'failed';
    deps.db.update(requests).set({ status, finishedAt: nowIso() }).where(current).run();
    throw e;
  }
}
