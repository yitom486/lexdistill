import { createHash, randomUUID } from 'node:crypto';
import type { ToolExecutionContext } from '@lexdistill/tool-core';

// A host call id identifies a single operation, even if its receipt is lost.
// Independent calls without an id are separate learning events.
export function toolRequestId({ sessionId, turnId, callId }: ToolExecutionContext) {
  return callId ? createHash('sha256').update(JSON.stringify([sessionId, turnId, callId])).digest('hex') : randomUUID();
}
