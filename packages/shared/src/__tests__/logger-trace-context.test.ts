import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { getLogLevel, logger, setLogContextResolver, setLogLevel } from '../logger.js';

describe('logger trace context injection', () => {
  const originalLevel = getLogLevel();

  afterEach(() => {
    setLogContextResolver(undefined);
    setLogLevel(originalLevel);
  });

  it('appends traceId and spanId only when resolver returns active trace context', () => {
    const infoSpy = spyOn(console, 'info').mockImplementation(() => {});
    try {
      setLogLevel('info');

      logger.info('plain-message');
      expect(infoSpy).toHaveBeenCalledTimes(1);
      expect(infoSpy.mock.calls[0]).toEqual(['plain-message']);

      setLogContextResolver(() => ({ traceId: 't-123', spanId: 's-456' }));
      logger.info('with-trace', { step: 2 });
      expect(infoSpy.mock.calls[1]).toEqual([
        'with-trace',
        { traceId: 't-123', spanId: 's-456', step: 2 },
      ]);

      logger.info('string-with-trace');
      expect(infoSpy.mock.calls[2]).toEqual([
        'string-with-trace',
        { traceId: 't-123', spanId: 's-456' },
      ]);
    } finally {
      infoSpy.mockRestore();
    }
  });
});
