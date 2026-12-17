import { expect, test } from 'bun:test';
import { ciDecision } from './release-ci';

const sha = 'a'.repeat(40);
const run = {
  id: 42, head_sha: sha, head_branch: 'master', head_repository: { full_name: 'yitom486/lexdistill' },
  event: 'push', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success',
};

test('only the exact master push for this repository can authorize CI reuse', () => {
  expect(ciDecision([run], sha)).toBe('reuse');
  for (const change of [{ head_sha: 'not-our-commit' }, { head_branch: 'other' },
    { head_repository: { full_name: 'another/fork' } }, { event: 'pull_request' }, { path: 'different.yml' }]) {
    expect(ciDecision([{ ...run, ...change }], sha)).toBe('run');
  }
  expect(ciDecision([], sha)).toBe('run');
});

test('pending CI must be awaited and failed CI cannot be bypassed by a stale green run', () => {
  expect(ciDecision([{ ...run, status: 'queued' }], sha)).toBe('wait');
  for (const conclusion of ['cancelled', 'skipped', 'failure', null]) {
    expect(ciDecision([run, { ...run, id: 43, conclusion }], sha)).toBe('stop');
  }
});
