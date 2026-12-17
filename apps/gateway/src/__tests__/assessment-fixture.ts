import { expect } from 'bun:test';
import { AssessmentPaperSchema } from '@lexdistill/protocol';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import type { GatewayDeps } from '../composition/gateway-deps.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';

export function assessmentFixture(repo = new DrizzleLearnerRepository(':memory:')) {
  const api = createLearningProgressRoutes({ repo } as GatewayDeps);
  const request = (route: string, body?: unknown, scope = 'tester/en') =>
    api.request('/api/assessment/' + scope + '/' + route, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  const paper = async (route: string, body?: unknown) => {
    const response = await request(route, body);
    expect(response.status).toBe(200);
    return AssessmentPaperSchema.parse(await response.json());
  };
  return { repo, request, paper, db: repo.getRawDb() };
}
