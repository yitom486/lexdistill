import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { GatewayServer } from '../../../apps/gateway/src/runtime/gateway-runtime.ts';
import { createCurriculumRoutes } from '../../../apps/gateway/src/modules/curriculum/http/curriculum-routes.ts';
import { ReadingPassageSetSchema } from '../../../packages/protocol/src/index.ts';

const output = process.argv[2];
assert(output);
const repo = new DrizzleLearnerRepository(':memory:');
const server = new GatewayServer(repo);
const route = createCurriculumRoutes({ repo, server, port: 0 });
const samples = [];
try {
  for (const language of ['EN', 'JA', 'KO'] as const)
    for (let difficulty = 1; difficulty <= 5; difficulty++) {
      const topic = 'Learning • 日常 "テスト" 🌱 {{topic}} {{id}} 한글';
      const res = await route.request('/api/reading/generate/other', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ origin: 'ai', language, topic, difficulty }),
      });
      assert.equal(res.status, 200);
      const set = ReadingPassageSetSchema.parse(await res.json());
      const requestId: string = '00000000-0000-4000-8000-' + String(samples.length + 1).padStart(12, '0');
      const id = 'read_ai_' + requestId;
      const { createdAt, ...data } = set;
      samples.push({
        request: { requestId, language: language.toLowerCase(), topic, difficulty },
        expected: {
          ...data,
          id,
          questions: data.questions.map((q) => ({ ...q, id: q.id.replace(data.id, id) })),
        },
      });
    }
  await Bun.write(output, JSON.stringify(samples));
} finally {
  await server.activeTurns.shutdown();
  await server.acpAdapterPool.closeAll();
  await server.telemetry.shutdown();
  repo.getRawDb().close();
}
