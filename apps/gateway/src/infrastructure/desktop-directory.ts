import { z } from 'zod';
import { BusinessError } from '@lexdistill/shared';
import { TocEntrySchema } from '@lexdistill/document-model';
import type { ProposedToc } from '../modules/library/tools/library-propose-toc-tool.js';
import { desktopOwner as userId } from './desktop-owner.js';
type Query =
  | { kind: 'window'; pageCount: number; bookmark: number | null; selected?: [number, number] }
  | {
      kind: 'draft';
      pageCount: number;
      first: number;
      last: number;
      smart: boolean;
      entries: ProposedToc['entries'];
      tocEndPage: number;
      pageOffset?: number | undefined;
    };
export type DirectoryRequest = { operation: 'studyDirectory'; userId: string; query: Query };

const invalid = () =>
  new BusinessError('E_TOC_RANGE_INVALID', '请核对目录页范围、章节层级和物理页码。', 'VALIDATION', true);
const unavailable = () => new BusinessError('E_TOC_READ', '本机未能核实目录，请重试。', 'DATABASE', true);
const page = z.number().int().positive().safe();
export function createDesktopDirectory(send: (request: DirectoryRequest) => Promise<unknown>) {
  async function run(query: Query) {
    const raw = await send({ operation: 'studyDirectory', userId, query });
    if (
      z
        .object({ error: z.literal('invalid') })
        .strict()
        .safeParse(raw).success
    )
      throw invalid();
    const receipt = z
      .object({ operation: z.literal('studyDirectory'), userId: z.literal(userId), data: z.unknown() })
      .strict()
      .safeParse(raw);
    if (!receipt.success) throw unavailable();
    return receipt.data.data;
  }
  async function pages(pageCount: number, bookmark: number | null, requested?: readonly number[]) {
    const selected = requested ? bounds(requested) : undefined;
    const reply = await run({ kind: 'window', pageCount, bookmark, ...(selected ? { selected } : {}) });
    const parsed = z
      .object({ kind: z.literal('window'), pageCount: z.literal(pageCount), first: page, last: page })
      .strict()
      .safeParse(reply);
    if (!parsed.success) throw unavailable();
    const { first, last } = parsed.data;
    if (
      first > last ||
      last > pageCount ||
      (selected ? first !== selected[0] || last !== selected[1] : last - first >= 30)
    )
      throw unavailable();
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  }
  async function draft(
    proposal: ProposedToc,
    original: readonly number[],
    pageCount: number,
    smart: boolean
  ) {
    const [first, last] = bounds(original);
    const { entries, tocEndPage, pageOffset } = proposal;
    const raw = await run({ kind: 'draft', entries, tocEndPage, pageOffset, first, last, pageCount, smart });
    const rows = z.array(TocEntrySchema.strict()).length(entries.length);
    const parsed = z
      .object({
        kind: z.literal('draft'),
        tocEndPage: z.literal(tocEndPage),
        entries: rows,
        mapping: z
          .discriminatedUnion('kind', [
            z.object({ kind: z.literal('review'), reason: z.string().trim().min(1) }).strict(),
            z
              .object({
                kind: z.literal('mapped'),
                entries: rows,
                roots: z.array(z.number().int().nonnegative().lt(entries.length)).min(2),
              })
              .strict(),
          ])
          .nullable(),
      })
      .strict()
      .safeParse(raw);
    if (!parsed.success || !!parsed.data.mapping !== smart) throw unavailable();
    const { mapping, entries: printed } = parsed.data;
    if (
      printed.some(
        (entry, i) =>
          entry.id !== 'toc-' + (i + 1) ||
          entry.title !== entries[i]?.title ||
          entry.startPage !== entries[i]?.startPage
      )
    )
      throw unavailable();
    if (
      mapping?.kind === 'mapped' &&
      (new Set(mapping.roots).size !== mapping.roots.length ||
        mapping.entries.some(
          (entry, i) =>
            entry.id !== printed[i]?.id ||
            entry.title !== printed[i]?.title ||
            entry.level !== printed[i]?.level ||
            entry.parentId !== printed[i]?.parentId ||
            entry.startPage <= tocEndPage ||
            (entry.endPage ?? entry.startPage) > pageCount
        ))
    )
      throw unavailable();
    return { ...proposal, entries: printed, ...(mapping ? { mapping } : {}) };
  }
  return { pages, draft };
}

function bounds(input: readonly number[]): [number, number] {
  const first = input[0],
    last = input.at(-1);
  if (!first || !last || input.some((p, i) => p !== first + i)) throw invalid();
  return [first, last];
}
