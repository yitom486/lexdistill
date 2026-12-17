import { and, eq, inArray } from 'drizzle-orm';
import { assessmentModelRequests as requests, assessmentPdfRanges as ranges } from '@lexdistill/storage-sqlite';
import type { PdfExamRequest } from '@lexdistill/protocol';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { evidenceHash } from '../persistence/evidence-hash.js';
import { invalid, type Scope } from './item-versions.js';
import { effectiveStatus } from './model-requests.js';

type Packet = PdfExamRequest['packet'];

export function pdfProgress({ db }: RepoDeps, scope: Scope, packet: Packet, totalPages: number) {
  const rows = db.select({ first: ranges.firstPage, last: ranges.lastPage,
    id: requests.requestId, status: requests.status, startedAt: requests.startedAt })
    .from(ranges).innerJoin(requests, and(eq(requests.requestId, ranges.requestId),
      eq(requests.language, ranges.language), eq(requests.userId, ranges.userId)))
    .where(and(eq(ranges.userId, scope.userId), eq(ranges.language, scope.language),
      eq(ranges.digest, packet.digest), inArray(requests.status, ['completed','running','unconfirmed']))).all();
  const completed = new Set<number>();
  const occupied = new Set<number>();
  const uncertain: string[] = [];
  const selected = packet.pages.map(p => p.page);
  let running = false;
  for (const row of rows) {
    const status = effectiveStatus(row);
    for (let n = row.first; n <= row.last; n++) {
      occupied.add(n);
      if (status === 'completed') completed.add(n);
    }
    if (!selected.some(n => n >= row.first && n <= row.last)) continue;
    if (status === 'running') running = true;
    if (status === 'unconfirmed') uncertain.push(row.id);
  }
  const blocked = selected.some(n => completed.has(n)) ? 'completed'
    : running ? 'running' : uncertain.length ? 'unconfirmed' : null;
  let next = blocked ? selected[0]! : selected.at(-1)! + 1;
  while (occupied.has(next)) next++;
  return {
    completed: [...completed].sort((a,b) => a-b), totalPages, blocked,
    nextPage: next <= totalPages ? next : null,
    retryRevision: blocked === 'unconfirmed' ? evidenceHash(packet.digest, selected, uncertain.sort()) : null,
  };
}

// Called in the same immediate transaction as the model request reservation.
// Its own page range does not exist yet. Recheck stale previews before any external work.
export function reservePdfRange(deps: RepoDeps, scope: Scope, input: PdfExamRequest) {
  const { packet, requestId } = input;
  const firstPage = packet.pages[0]!.page;
  const lastPage = packet.pages.at(-1)!.page;
  const { blocked, retryRevision } = pdfProgress(deps, scope, packet, lastPage);
  if (blocked === 'completed') invalid('选区包含已识别的页面，请查看待审区或选择尚未识别的页面。');
  if (blocked === 'running') invalid('所选页面仍在识别。');
  if (retryRevision !== (input.retryRevision ?? null)) invalid('停止状态尚未核对或已变化，请重新预览后确认。');
  deps.db.insert(ranges).values({ ...scope, requestId, digest: packet.digest, firstPage, lastPage }).run();
}
