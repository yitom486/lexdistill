import { expect, it } from 'bun:test';
import { evaluateTrajectory, scenarios } from './evaluation/trajectory.js';

for (const language of ['en','ja','ko'] as const) {
  for (const scenario of scenarios) {
    it('replays ' + language + ' · ' + scenario.id + ' through imported papers and scoped evidence', async () => {
      const result = await evaluateTrajectory(language, scenario);
      expect(result.observed).toEqual(scenario.expected);
      expect(result.leaked).toBe(false);
      expect(result.extraPapers).toBe(0);
      expect(result.mismatchedItems).toEqual([]);
    });
  }
}
