import type { AgentAdapter, AgentSession, CreateSessionOptions } from '@lexdistill/agent-runtime';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';

export const testModelChoice = { runtimeId: 'codex-native', modelId: 'model-a', effort: 'low' };
export function fakeTextModel() {
  const creates: CreateSessionOptions[] = [];
  const sent: string[] = [];
  const imageCounts: number[] = [];
  const events: string[] = [];
  const control = { output: '{}', wait: false, failInterrupt: false, noOptions: false, incomplete: false };
  let finish = () => {};
  const adapter: AgentAdapter = {
    id: 'test', name: 'test',
    resumeSession: async () => err(new BusinessError('E_TEST', '无会话', 'AGENT_RUNTIME')),
    async createSession(options) {
      creates.push(options);
      const release = Promise.withResolvers<void>();
      finish = () => release.resolve();
      const session: AgentSession = {
        sessionId: options.sessionId,
        async *send(input) {
          sent.push(input.message);
          imageCounts.push(input.attachments?.length ?? 0);
          if (control.wait) await release.promise;
          if (control.incomplete) { yield { type: 'TEXT_DELTA', delta: control.output }; return; }
          yield { type: 'COMPLETED', finalOutput: control.output };
        },
        submitApproval: async () => ok(undefined), submitToolResult: async () => ok(undefined), steer: async () => ok(undefined),
        interrupt: async () => {
          events.push('stop'); release.resolve();
          return control.failInterrupt ? err(new BusinessError('E_TEST', '未确认', 'AGENT_RUNTIME')) : ok(undefined);
        },
        close: async () => { events.push('close'); release.resolve(); return ok(undefined); },
      };
      return ok(session);
    },
  };
  return { finish: () => finish(), adapter, control, sent, creates, events, imageCounts };
}

export function modelFixture(path = ':memory:') {
  const repo = new DrizzleLearnerRepository(path);
  const mock = fakeTextModel();
  const { control, adapter } = mock;
  const server = new GatewayServer(repo, adapter);
  server.getRuntimeOptions = async () => control.noOptions ? { models: [], efforts: [], error: 'not ready' }
    : { models: [{ value: 'model-a', label: 'Model' }], efforts: ['low'] };
  const api = createLearningProgressRoutes({ repo, server, port: 0 });
  const request = (route: string, body?: unknown, scope = 'private-user/en') =>
    api.request('/api/assessment/' + scope + '/' + route, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  const db = repo.getRawDb();
  return { ...mock, request, repo, server, db, service: repo.assessment('private-user', 'en') };
}
