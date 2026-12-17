// Local smoke diagnostics only. Keep text, model configuration, paths and learner identifiers out of logs.
export function importTiming(stage: 'options' | 'open' | 'prompt' | 'release', start: number) {
  if (process.env['LEXDISTILL_IMPORT_TIMING'] === '1') {
    console.info(`[import-timing] ${stage} ${Math.round(performance.now() - start)}`);
  }
}
