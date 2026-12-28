import { describe, expect, it } from 'bun:test';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { isOk } from '@lexdistill/shared';
import { createHash } from 'node:crypto';
import { fingerprintLocalPdf, readLocalPdfFile, stripLocalPdfPathQuotes } from '../application/pdf-import/local-file.js';

describe('stripLocalPdfPathQuotes（网关入口剥引号）', () => {
  it('成对引号剥掉，无引号不变，不成对不动', () => {
    expect(stripLocalPdfPathQuotes('"C:\\Books\\a.pdf"')).toBe('C:\\Books\\a.pdf');
    expect(stripLocalPdfPathQuotes("'C:\\Books\\a.pdf'")).toBe('C:\\Books\\a.pdf');
    expect(stripLocalPdfPathQuotes('C:\\Books\\a.pdf')).toBe('C:\\Books\\a.pdf');
    expect(stripLocalPdfPathQuotes('"C:\\Books\\a.pdf')).toBe('"C:\\Books\\a.pdf');
  });
});

describe('readLocalPdfFile 带引号路径可直读（临时文件，跑完即删）', () => {
  it('两端双引号包裹的绝对路径读出同一文件', async () => {
    const dir = await fsp.mkdtemp(path.join(tmpdir(), 'cmd10-quote-'));
    try {
      const file = path.join(dir, 'q.pdf');
      await fsp.writeFile(file, new TextEncoder().encode('%PDF-1.4 quote-probe'));
      const res = await readLocalPdfFile(`"${file}"`);
      expect(isOk(res)).toBe(true);
      if (!isOk(res)) return;
      expect(res.value.filename).toBe('q.pdf');
      expect(res.value.bytes.length).toBeGreaterThan(0);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

it('reads the same fingerprint across chunk boundaries and rejects invalid or oversized PDFs', async () => {
  const dir = await fsp.mkdtemp(path.join(tmpdir(), 'pdf-fingerprint-'));
  const file = path.join(dir, '目录.pdf');
  try {
    const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(3 * 1024 * 1024 + 13, 75), Buffer.from('%%EOF')]);
    await fsp.writeFile(file, bytes);
    const expected = createHash('sha256').update(bytes).digest('hex');
    expect(await fingerprintLocalPdf(`"${file}"`)).toEqual({ ok: true, value: expected });
    await fsp.writeFile(file, 'broken');
    expect((await fingerprintLocalPdf(file)).ok).toBe(false);
    await fsp.writeFile(file, '%PDF-');
    await fsp.truncate(file, 500 * 1024 * 1024 + 1);
    expect((await fingerprintLocalPdf(file)).ok).toBe(false);
  } finally { await fsp.rm(dir, { recursive: true, force: true }); }
});
