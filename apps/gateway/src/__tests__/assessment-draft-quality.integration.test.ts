import { seedReviewChoice } from './assessment-review-fixture.js';
import { expect, it } from 'bun:test';
import { modelFixture, testModelChoice } from './assessment-model-fixture.js';

const first = {
  content: { type: 'choice', skillId: 'en.reading.detail', level: null, passage: null,
    prompt: 'Where do visitors meet?', options: ['At the park', 'At the museum'], answer: 'A', explanation: '在公园集合。' },
  evidence: { kind: 'quote', quote: 'meet at the park' },
};
const second = {
  content: { ...first.content, prompt: 'Where do tours end?', options: ['At the library', 'At the station'], explanation: '在图书馆结束。' },
  evidence: { kind: 'quote', quote: 'end at the library' },
};
const source = { label: 'Private', rights: 'original', url: null, type: 'choice',
  text: 'Visitors meet at the park.', additional: ['Tours end at the library...'] };

for (const [name, patch] of [
  ['explicit answer in option', { options: ['At the library [正确答案]', 'At the station'] }],
  ['key in prompt', { prompt: 'Where do tours end?\nAnswer: A' }],
  ['correct tag', { options: ['At the library (correct)', 'At the station'] }],
  ['Japanese key', { prompt: 'どこで終わりますか。\n正解：Ａ' }],
  ['Korean key', { prompt: '어디에서 끝납니까? 정답: A' }],
  ['tick', { options: ['At the library ✅', 'At the station'] }],
  ['invisible duplicate', { options: ['At the library', 'At the li\u200Bbrary'] }],
  ['empty option', { options: ['At the library', '\u200D'] }],
  ['punctuation quote', {}],
] as const) {
  it('rejects ' + name + ' in item two and rolls back the entire batch', async () => {
    const { request, control, db, service, sent } = modelFixture();
    try {
      const { token } = await (await request('material/preview', source)).json();
      const input = { material: source, token, requestId: 'pair', consent: true, model: testModelChoice };
      control.output = JSON.stringify({ questions: [first, { content: { ...second.content, ...patch },
        evidence: name === 'punctuation quote' ? { kind: 'quote', quote: '...' } : second.evidence }] });
      const bad = await request('generate', input);
      expect(bad.status).toBe(400);
      expect(await bad.text()).toContain('第 2 题');
      expect(service.status('pair').status).toBe('failed');
      expect(service.library().items).toHaveLength(0);
      expect(sent).toHaveLength(1);
      control.output = JSON.stringify({ questions: [first, second] });
      expect((await request('generate', { ...input, requestId: 'fixed' })).status).toBe(200);
      expect(service.pending().items).toHaveLength(2);
    } finally { db.close(); }
  });
}

it('rejects a blank supplied as its own grading key but allows a short Japanese answer', async () => {
  const { request, control, db, repo } = modelFixture();
  try {
    const scope = 'private-user/ja';
    const material = { label: 'test', rights: 'original', url: null, text: '明日の朝、私たちの集合場所は駅です。', type: 'fill' };
    const preview = await request('material/preview', material, scope);
    expect(preview.status).toBe(200);
    const { token } = await preview.json();
    const generate = (answer: string, requestId: string) => {
      control.output = JSON.stringify({ questions: [{ content: { type: 'fill', skillId: 'jp.reading.detail',
        level: null, passage: null, answers: [answer], prompt: '集合場所は___です。', explanation: '在车站集合。' },
        evidence: { kind: 'quote', quote: '駅です' } }] });
      return request('generate', { token, material, consent: true, requestId, model: testModelChoice }, scope);
    };
    expect((await generate('___','blank')).status).toBe(400);
    expect((await generate('駅','valid')).status).toBe(200);
    expect(repo.assessment('private-user','ja').pending().items).toHaveLength(1);
  } finally { db.close(); }
});

it('keeps actual alternatives, meaningful capitalization and literal single-character answers', async () => {
  const { request, control, db, service } = modelFixture();
  try {
    const material = { ...source, text: 'Her name is May. She can leave tomorrow.', additional: undefined };
    const { token } = await (await request('material/preview', material)).json();
    control.output = JSON.stringify({ questions: [{ content: { ...first.content,
      prompt: 'Choose the correctly capitalized name. Answer: A or B?', options: ['May', 'may'], explanation: '人名开头大写。' },
      evidence: { kind: 'quote', quote: 'Her name is May' } }] });
    expect((await request('generate', { material, token, requestId: 'caps', consent: true, model: testModelChoice })).status).toBe(200);
    expect(service.pending().items[0]?.conflict).toBeNull();
  } finally { db.close(); }
});

it('keeps legacy answer leaks out of blind checks and approval, without spending another turn', async () => {
  const { request, repo, db, service, sent } = modelFixture();
  try {
    const token = seedReviewChoice(repo, 'private-user', 'marked');
    expect(service.pending().items[0]?.conflict).toContain('答案');
    expect((await request('blind-check', { token, model: testModelChoice, consent: true, requestId: 'blind' })).status).toBe(400);
    expect((await request('review', { requestId: 'accept', versionId: token, action: 'approve' })).status).toBe(400);
    expect((await request('review', { requestId: 'discard', versionId: token, action: 'reject' })).status).toBe(200);
    expect(sent).toHaveLength(0);
  } finally { db.close(); }
});
