import { createHash } from 'node:crypto';

export function evidenceHash(...fields: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}
