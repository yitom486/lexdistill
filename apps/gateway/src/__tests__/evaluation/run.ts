import { isDeepStrictEqual } from 'node:util';
import { reviewPacket, scorePacket, syntheticReport } from './review.js';
import { evaluateTrajectory, scenarios } from './trajectory.js';

async function report() {
  const replay = [];
  for (const language of ['en', 'ja', 'ko'] as const) {
    for (const scenario of scenarios) {
      const result = await evaluateTrajectory(language, scenario);
      const [decision, reason, focus, recent, earlier] = result.observed;
      const matched = isDeepStrictEqual(result.observed, scenario.expected) &&
        !result.leaked && !result.extraPapers && !result.mismatchedItems.length;
      replay.push({ language, scenario: scenario.id, matched, decision, reason, focus, recent, earlier });
    }
  }
  const mismatches = replay.filter(row => !row.matched).length;
  const questions = syntheticReport();
  if (mismatches || questions.perLanguage.some(({ localCategoryOnly: local }) => local.exact !== local.compared)) {
    process.exitCode = 1;
  }
  return { questions, mismatches, replay };
}

async function main(args: string[]) {
  const [command = 'report', path] = args;
  if (command === 'report' && args.length <= 1) return report();
  if (command === 'review' && args.length === 1) return reviewPacket();
  if (command === 'score' && args.length === 2 && path) {
    const file = Bun.file(path);
    if (file.size > 256 * 1024) throw new Error();
    return scorePacket(await file.json());
  }
  throw new Error();
}

try {
  console.log(JSON.stringify(await main(Bun.argv.slice(2)), null, 2));
} catch {
  console.error('评测未完成。请核对命令、样本版本及标注格式，详见 docs/learning-evaluation.md。');
  process.exitCode = 1;
}
