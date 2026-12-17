import { readingObservationsV1, type ReadingObservation } from './reading-evidence-v1.js';

const models = ['frequency', 'beta11', 'bkt'] as const;
type Model = typeof models[number];
type Score = { n: number; squared: number; predictions: number; actual: number };

// Explicit experimental parameters. Not fitted, not a placement method.
const bkt = { prior: 0.5, learn: 0.1, slip: 0.1, guess: 1 / 3 };

function predict(training: readonly ReadingObservation[]): Record<Model, number> {
  let correct = 0;
  let known = bkt.prior;
  for (const item of training) {
    if (item.correct) correct++;
    const mastered = known * (item.correct ? 1 - bkt.slip : bkt.slip);
    const learning = (1 - known) * (item.correct ? bkt.guess : 1 - bkt.guess);
    const posterior = mastered / (mastered + learning);
    known = posterior + (1 - posterior) * bkt.learn;
  }
  return {
    frequency: correct / training.length,
    beta11: (correct + 1) / (training.length + 2),
    bkt: known * (1 - bkt.slip) + (1 - known) * bkt.guess,
  };
}

/** Offline rolling evaluation. Each held-out paper is predicted before observing any of its answers. */
export function compareReadingModelsV1(rows: readonly ReadingObservation[]) {
  const grouped = readingObservationsV1(rows);
  const eligible = new Set(grouped.refs.filter(ref => ref.group === 'first').map(ref => ref.ref));
  const pool = rows.filter(e => eligible.has(e.ref)).sort((a, b) =>
    Date.parse(a.submittedAt) - Date.parse(b.submittedAt) || (a.ref < b.ref ? -1 : 1));
  const empty = (): Score => ({ n: 0, squared: 0, predictions: 0, actual: 0 });
  const scores = { frequency: empty(), beta11: empty(), bkt: empty() };
  const folds = [];
  for (const paperId of new Set(pool.map(row => row.paperId))) {
    const test = pool.filter(row => row.paperId === paperId);
    const start = Math.min(...test.map(row => Date.parse(row.openedAt)));
    const blocked = new Set(test.map(e => e.materialKey));
    const train = pool.filter(row => row.paperId !== paperId && !blocked.has(row.materialKey) &&
      start - Date.parse(row.submittedAt) >= 86_400_000);
    if (!train.length) continue;
    const predictions = predict(train);
    for (const model of models) {
      const score = scores[model];
      for (const event of test) {
        score.n++;
        score.actual += Number(event.correct);
        score.predictions += predictions[model];
        score.squared += (predictions[model] - Number(event.correct)) ** 2;
      }
    }
    folds.push({ train: train.map(e => e.ref), test: test.map(e => e.ref), predictions });
  }
  return {
    algorithmId: 'reading-comparison', algorithmVersion: '1.0.0', bkt: { ...bkt },
    eligible: pool.length, tested: scores.beta11.n, observations: rows.length, folds,
    models: models.map(model => {
      const score = scores[model];
      return { model, n: score.n, brier: score.n ? score.squared / score.n : null,
        calibrationBias: score.n ? (score.predictions - score.actual) / score.n : null };
    }),
  };
}
