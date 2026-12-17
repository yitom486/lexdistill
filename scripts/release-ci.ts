import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { stableVersion } from './release-plan';

const repo = 'yitom486/lexdistill';
type Run = {
  id: number; head_sha: string; head_branch: string; event: string; path: string;
  head_repository: { full_name: string } | null; status: string; conclusion: string | null;
};

function command(program: string, ...args: string[]) {
  return execFileSync(program, args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 4_000_000 }).trim();
}

export function ciDecision(runs: Run[], sha: string) {
  const latest = runs.filter(r => r.head_sha === sha && r.head_branch === 'master' && r.event === 'push' &&
    r.head_repository?.full_name === repo && r.path === '.github/workflows/ci.yml').sort((a,b) => b.id - a.id)[0];
  if (!latest) return 'run';
  if (latest.status !== 'completed') return 'wait';
  return latest.conclusion === 'success' ? 'reuse' : 'stop';
}

if (import.meta.main) {
  const tag = process.env.RELEASE_TAG ?? '';
  if (process.env.GITHUB_REPOSITORY !== repo || !tag.startsWith('v')) throw new Error('Invalid repository or release tag');
  const version = stableVersion(tag.slice(1));
  const sha = command('git', 'rev-parse', 'refs/tags/' + tag + '^{commit}');
  command('git', 'merge-base', '--is-ancestor', sha, 'origin/master');
  if (process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_SHA !== sha)
    throw new Error('Tag differs from the triggering commit');
  if (JSON.parse(command('git','show', sha + ':apps/desktop/src-tauri/tauri.conf.json')).version !== version)
    throw new Error('Version differs from tag');
  const path = 'repos/' + repo + '/actions/workflows/ci.yml/runs?branch=master&event=push&head_sha=' + sha;
  for (let attempt = 0; ; attempt++) {
    const runs = JSON.parse(command('gh', 'api', path)).workflow_runs;
    const decision = ciDecision(runs, sha);
    if (decision === 'stop') throw new Error('CI did not pass. Resolve the master check before publishing.');
    if (decision === 'wait' || (decision === 'run' && attempt < 3)) {
      if (attempt >= 120) throw new Error('Timed out waiting for master CI');
      if (attempt % 6 === 0) console.log('Waiting for CI on', sha);
      await Bun.sleep(decision === 'wait' ? 20_000 : 5_000);
      continue;
    }
    console.log('CI decision', decision, sha);
    appendFileSync(process.env.GITHUB_OUTPUT!, 'sha=' + sha + '\ntag=' + tag + '\nci=' + decision + '\n');
    break;
  }
}
