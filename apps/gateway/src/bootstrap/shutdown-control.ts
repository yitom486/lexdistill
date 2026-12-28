export type ShutdownReason = 'stdin' | 'SIGINT' | 'SIGTERM';

export interface ShutdownController {
  request(reason: ShutdownReason): void;
  isRequested(): boolean;
}

export interface ShutdownControllerOptions {
  stop: (closeActiveConnections: boolean) => void | Promise<void>;
  exit: (code: number) => void;
  reportError?: (error: unknown) => void;
}

/**
 * Creates the single-flight shutdown state machine used by both entrypoints.
 * The first request owns listener.stop and exit; later signals/commands are
 * deliberately ignored so shutdown cannot race itself.
 */
export function createShutdownController(options: ShutdownControllerOptions): ShutdownController {
  let requested = false;

  return {
    request(_reason) {
      if (requested) return;
      requested = true;
      void (async () => {
        let exitCode = 0;
        try {
          await options.stop(true);
        } catch (error) {
          exitCode = 1;
          options.reportError?.(error);
        } finally {
          options.exit(exitCode);
        }
      })();
    },
    isRequested() {
      return requested;
    },
  };
}

interface GatewayResources {
  assessmentTurns?: { shutdown(): Promise<void> };
  pipelineJobs: { shutdown(): Promise<void> };
  activeTurns: { shutdown(): Promise<void> };
  acpAdapterPool: { closeAll(): Promise<void> };
  telemetry: { shutdown(): Promise<void> };
}

/** Stop accepting work first. A failed cleanup must not skip the remaining owners. */
export async function shutdownGateway(stopListening: () => void | Promise<void>, gateway: GatewayResources,
  generation?: { shutdown(): Promise<void> }
) {
  const failures: unknown[] = [];
  const attempt = async (release: () => void | Promise<void>) => {
    try {
      await release();
    } catch (cause) {
      failures.push(cause);
    }
  };
  await Promise.all([
    attempt(stopListening),
    attempt(() => gateway.pipelineJobs.shutdown()),
    Promise.all([
      attempt(() => gateway.activeTurns.shutdown()),
      attempt(() => gateway.assessmentTurns?.shutdown()),
      attempt(() => generation?.shutdown()),
    ]).then(() => attempt(() => gateway.acpAdapterPool.closeAll())),
  ]);
  await attempt(() => gateway.telemetry.shutdown());
  if (failures.length) throw new AggregateError(failures, '网关资源未全部释放。');
}

export interface ShutdownInput {
  on(event: 'data', listener: (chunk: unknown) => void): unknown;
}

// UTF-8 control frames share stdin. Discard oversized lines in full, without
// dropping the following shutdown or acknowledgement in the same chunk.
export function createShutdownCommandParser(onShutdown: () => void, onReview?: (line: string) => void) {
  let buffer = '';
  let discard = false;
  const decoder = new TextDecoder();
  return {
    push(chunk: unknown): void {
      const text = typeof chunk === 'string' ? chunk
        : chunk instanceof Uint8Array ? decoder.decode(chunk, { stream: true }) : '';
      const pieces = text.split('\n');
      for (const [index, piece] of pieces.entries()) {
        // A checkpoint can list hundreds of committed chapter IDs.
        const prefix = buffer.length >= 8 ? buffer : buffer + piece.slice(0, 8);
        const limit = prefix.startsWith('@review ') ? 2 * 1024 * 1024 : 2048;
        if (buffer.length + piece.length > limit) discard = true;
        if (!discard) buffer += piece;
        if (index === pieces.length - 1) break;
        const line = buffer.replace(/\r$/, '');
        if (!discard && line === 'shutdown') onShutdown();
        if (!discard && line.startsWith('@review ')) onReview?.(line);
        discard = false;
        buffer = '';
      }
    },
  };
}

export function attachShutdownStdin(input: ShutdownInput, onShutdown: () => void, onReview?: (line: string) => void): void {
  const parser = createShutdownCommandParser(onShutdown, onReview);
  input.on('data', (chunk) => parser.push(chunk));
}

export interface ShutdownSignalInput {
  on(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
}

export function attachShutdownSignals(
  input: ShutdownSignalInput,
  onShutdown: (reason: Exclude<ShutdownReason, 'stdin'>) => void,
): void {
  input.on('SIGINT', () => onShutdown('SIGINT'));
  input.on('SIGTERM', () => onShutdown('SIGTERM'));
}
