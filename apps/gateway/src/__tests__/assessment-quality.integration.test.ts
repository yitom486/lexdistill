import { seedReviewChoice } from './assessment-review-fixture.js';
import { expect, it } from 'bun:test';
import { modelFixture, testModelChoice } from './assessment-model-fixture.js';

const material = { label: 'Private label', url: 'https://example.org/private', rights: 'original',
  text: 'Tours start at the red gate at nine on Monday.', type: 'choice' };
const content = { type: 'choice', skillId: 'en.reading.detail', level: null, passage: null,
  prompt: 'Where do tours start?', options: ['At the red gate', 'At the main entrance'], answer: 'A', explanation: 'Private rubric' };
const evidence = { kind: 'quote', quote: 'at the red gate' };

function setup() {
  const fixture = modelFixture();
  const { request, control } = fixture;
  const generate = async (patch: Partial<typeof content> = {}, requestId = 'sample') => {
    const { token } = await (await request('material/preview', material)).json();
    control.output = JSON.stringify({ questions: [{ content: { ...content, ...patch }, evidence }] });
    return request('generate', { token, material, consent: true, model: testModelChoice, requestId });
  };
  return { ...fixture, generate };
}

it('rejects the real When/place failure, inverse and clock/day mismatch before storing AI questions', async () => {
  const { generate, db, service } = setup();
  try {
    for (const [i, patch] of [
      { prompt: 'When do tours start?' },
      { options: ['At nine.', 'At eleven.'] },
      { prompt: 'What time do tours start?', options: ['At nine.', 'On Monday.'] },
    ].entries()) {
      const response = await generate(patch, 'bad' + i);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain('第 1 题');
      expect(service.status('bad' + i).status).toBe('failed');
      expect(service.library().items).toHaveLength(0);
    }
    expect((await generate()).status).toBe(200);
    expect(service.pending().items).toHaveLength(1);
  } finally { db.close(); }
});

it('allows mixed time units for When and time qualifiers on a location', async () => {
  for (const patch of [
    { prompt: 'When do tours start?', options: ['At nine.', 'On Tuesday.'] },
    { prompt: 'Where do tours start on Monday?', options: ['At the red gate at nine', 'At the main entrance'] },
  ]) {
    const { generate, db } = setup();
    try { expect((await generate(patch)).status).toBe(200); }
    finally { db.close(); }
  }
});

async function draft() {
  const fixture = setup();
  const { versionIds } = await (await fixture.generate()).json();
  const versionId = versionIds[0];
  return { ...fixture, check: { token: versionId, requestId: 'blind', model: testModelChoice, consent: true },
    approve: { requestId: 'approve', action: 'approve', versionId } };
}

it('checks only a scoped pending choice in a fresh session and persists disagreement across retries', async () => {
  const { request, service, db, check, approve, control, sent, creates } = await draft();
  try {
    expect((await request('blind-check', { ...check, consent: false })).status).toBe(400);
    expect((await request('blind-check', check, 'other/en')).status).toBe(400);
    expect((await request('blind-check', check, 'private-user/ja')).status).toBe(400);
    expect(sent).toHaveLength(1);
    control.output = JSON.stringify({ issue: 'none', answer: 'B' });
    const result = await request('blind-check', check);
    expect(result.status).toBe(200);
    const receipt = await result.json();
    expect(receipt).toMatchObject({ versionId: check.token, verdict: 'disagree', answer: 'B' });
    expect(await (await request('blind-check', check)).json()).toEqual(receipt);
    expect((await request('blind-check', { ...check, requestId: 'again' })).status).toBe(400);
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[1]!)).toEqual({ language: 'en', passage: material.text, prompt: content.prompt, options: content.options });
    expect(creates[1]).toMatchObject({ tools: [], ephemeral: true });
    expect(creates[1]!.sessionId).not.toBe(creates[0]!.sessionId);
    expect(service.pending().items[0]?.blind).toMatchObject(receipt);
    expect((await request('review', approve)).status).toBe(400);
    expect((await request('review', { ...approve, action: 'reject' })).status).toBe(200);
    expect(service.library().items[0]?.state).toBe('excluded');
  } finally { db.close(); }
});

it('keeps agreement pending and requires an explicit approval, blocks approval during checking', async () => {
  const { request, service, db, check, approve, control, sent, finish } = await draft();
  try {
    control.wait = true;
    control.output = JSON.stringify({ issue: 'none', answer: 'A' });
    const promise = request('blind-check', check);
    for (let i = 0; i < 100 && sent.length < 2; i++) await Bun.sleep(5);
    expect(sent).toHaveLength(2);
    expect((await request('review', approve)).status).toBe(400);
    finish();
    expect(await (await promise).json()).toMatchObject({ verdict: 'agree' });
    expect(service.pending().items).toHaveLength(1);
    expect((await request('review', approve)).status).toBe(200);
    expect((await request('blind-check', { ...check, requestId: 'late' })).status).toBe(400);
  } finally { finish(); db.close(); }
});

it('never treats invalid, ambiguous or mismatched blind responses as verified', async () => {
  for (const issue of ['ambiguous', 'unsupported', 'mismatch']) {
    const { request, service, db, check, approve, control } = await draft();
    try {
      control.output = JSON.stringify({ issue: 'none', answer: 'C' });
      expect((await request('blind-check', { ...check, requestId: 'invalid' })).status).toBe(400);
      expect(service.status('invalid').status).toBe('failed');
      control.output = JSON.stringify({ issue, answer: null });
      expect(await (await request('blind-check', check)).json()).toMatchObject({ verdict: issue, answer: null });
      expect((await request('review', approve)).status).toBe(400);
    } finally { db.close(); }
  }
});

it('blocks approval of legacy mismatches while preserving manual rejection', async () => {
  const { request, repo, service, db, sent } = setup();
  try {
    const versionId = seedReviewChoice(repo, 'private-user', 'category');
    expect(service.pending().items[0]?.conflict).toContain('地点');
    expect((await request('review', { requestId: 'accept', versionId, action: 'approve' })).status).toBe(400);
    expect((await request('review', { requestId: 'reject', versionId, action: 'reject' })).status).toBe(200);
    expect(sent).toHaveLength(0);
  } finally { db.close(); }
});

it('stops the isolated blind turn, leaves a cancelled receipt and never approves or retries it automatically', async () => {
  const { request, db, check, control, sent, service, finish, events } = await draft();
  try {
    control.wait = true;
    control.output = JSON.stringify({ issue: 'none', answer: 'A' });
    const task = request('blind-check', check);
    for (let i = 0; i < 200 && sent.length < 2; i++) await Bun.sleep(5);
    expect(sent).toHaveLength(2);
    const cancelled = await request('model-requests/blind/cancel', {});
    expect(await cancelled.json()).toMatchObject({ status: 'cancelled' });
    expect((await task).ok).toBe(false);
    expect(events.slice(-2)).toEqual(['stop', 'close']);
    expect(service.pending().items[0]?.blind).toMatchObject({ verdict: 'cancelled' });
    expect((await request('blind-check', check)).ok).toBe(false);
    expect(sent).toHaveLength(2);
  } finally { finish(); db.close(); }
});
