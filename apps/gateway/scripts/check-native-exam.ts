import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  GeneratedQuestionReceiptSchema,
  PendingQuestionsSchema,
  PdfExamPreviewSchema,
} from '@lexdistill/protocol';
import { sampleExam } from '../src/__tests__/assessment-pdf-fixture.js';
import { type desktopFixture, userId } from './desktop-fixture-api.js';

export async function checkNativeExam(api: ReturnType<typeof desktopFixture>, home: string, modelId: string) {
  const base = 'assessment/' + userId + '/en/';
  const bytes = await sampleExam(['Private cover', '1. She ___ here. A. is B. are', '2. They ___ here.']);
  const source = {
    pdf: Buffer.from(bytes).toString('base64'),
    label: 'Private exam',
    rights: 'original',
    start: 2,
    end: 3,
  };
  const preview = async () => PdfExamPreviewSchema.parse(await api(base + 'pdf-preview', source));
  const config = {
    model: { runtimeId: 'codex-native', modelId, effort: 'low' },
    requestId: 'exam',
    consent: true,
  };
  const old = await preview();
  const previous = { ...config, token: old.token, packet: old.packet };
  await api(base + 'pdf-exam', { ...previous, consent: false }, 400);
  await api(base + 'pdf-exam', { ...previous, packet: { ...old.packet, label: 'changed' } }, 400);
  const { packet, token } = await preview();
  assert.deepEqual(
    packet.pages.map((item) => item.page),
    [2, 3],
  );
  await api(base + 'pdf-exam', previous, 400);
  const request = { ...config, packet, token };
  const receipt = GeneratedQuestionReceiptSchema.parse(await api(base + 'pdf-exam', request));
  assert.equal(receipt.versionIds.length, 2);
  assert.deepEqual(await api(base + 'pdf-exam', request), receipt);
  const pending = PendingQuestionsSchema.parse(await api(base + 'pending'));
  assert.deepEqual(pending.items.map((item) => item.versionId).sort(), [...receipt.versionIds].sort());
  for (const item of pending.items) assert.equal(item.provenance.evidence?.kind, 'inferred');
  assert.equal((await preview()).progress.blocked, 'completed');
  const digests = packet.pages.map(({ png }) => createHash('sha256').update(png, 'base64').digest('hex'));
  const trace = readFileSync(join(home, 'trace'), 'utf8');
  assert.deepEqual(trace.match(/^pages .+$/gm), ['pages ' + digests.join(' ')]);
}
