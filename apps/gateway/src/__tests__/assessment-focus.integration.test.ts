import { expect, it } from 'bun:test';
import { modelFixture, testModelChoice } from './assessment-model-fixture.js';

const slot = { type: 'choice', skillId: 'en.reading.detail', level: 'B1' };
const output = {
  guidance: { basis: 'recent', method: '先圈出时间词，再定位原句。', next: '另找一段时刻表，独立核对出发时间。' },
  questions: [{ content: { ...slot, passage: 'The last train leaves at noon.',
    prompt: 'When is the final departure?', options: ['At noon', 'Midnight'], answer: 'A', explanation: '原文 at noon 指中午。' },
    evidence: { kind: 'quote', quote: 'at noon' } }],
};

async function setup(language: 'en' | 'ja' | 'ko' = 'en') {
  const f = modelFixture();
  const scope = 'private-user/' + language;
  const goal = { en: 'IELTS', ja: 'JLPT_N3', ko: 'TOPIK_I' } as const;
  expect((await f.repo.updateLearnerProfile('private-user', {
    targetLanguage: language, studyGoal: goal[language], learnerLevel: 'ADVANCED',
  })).ok).toBe(true);
  const service = f.repo.assessment('private-user', language);
  const skillId = (language === 'ja' ? 'jp' : language) + '.reading.detail';
  const file = { label: 'private-label', rights: 'authorized' as const, url: null, format: 'json' as const,
    text: JSON.stringify(['Mira', 'Joy', 'Sam'].map((name, i) => ({
      ...slot, skillId, id: 'q' + i, language, passage: name + ' meets Theo at two.',
      prompt: 'When?', options: ['At two','At six'], answer: 'A', explanation: 'private-key',
    }))) };
  service.commit(file, service.preview(file).token);
  const origins = service.library().items.flatMap(q => q.origins);
  const submit = async (i: number, assistance: 'assisted' | 'declared-solo' = 'declared-solo') => {
    const paper = service.open({ requestId: 'run' + i, mode: 'practice', origins: [origins[i]!.id] });
    await service.answer(paper.id, { answers: ['B'], assistance, revision: 0 }, 'submit');
    return { paperId: paper.id, ordinal: 0 };
  };
  const excluded = await submit(0, 'assisted');
  const focus = await submit(1);
  const preview = () => f.request('focus-preview', focus, scope);
  const input = (token: string) => ({ focus, token, model: testModelChoice, consent: true, requestId: 'guided' });
  f.control.output = JSON.stringify(output);
  return { ...f, service, focus, excluded, submit, preview, input, scope, skillId };
}

for (const language of ['en','ja','ko'] as const) {
  it('previews only the selected ' + language + ' group, locally and without identifiers in the payload', async () => {
    const f = await setup(language);
    try {
      expect((await f.request('focus-preview', f.excluded, f.scope)).status).toBe(400);
      expect((await f.request('focus-preview', f.focus, 'other/en')).status).toBe(400);
      const res = await f.preview();
      expect(res.status).toBe(200);
      const { context, token } = await res.json();
      expect(context).toEqual({ language, slots: [{ ...slot, skillId: f.skillId }], profile: {
        kind: 'file', stage: 'collect', priority: 'recent', independent: { total: 1, correct: 0 },
        recent: { total: 1, correct: 0 }, earlier: null, corrected: { total: 0, correct: 0 },
        retained: { total: 0, correct: 0 }, transfer: null,
      } });
      expect(JSON.stringify(context)).not.toMatch(/private|Theo|When|At two|20\d\d-|[a-f0-9]{32}/);
      expect(await (await f.request('focus-revoke', { token }, f.scope)).json()).toEqual({ revoked: true });
      expect((await f.request('generate', f.input(token), f.scope)).status).toBe(400);
      expect(f.creates).toHaveLength(0);
    } finally { f.db.close(); }
  });
}

it('requires consent and a single scoped grant, sends exactly the preview and saves only a pending draft', async () => {
  const f = await setup();
  try {
    const { context, token } = await (await f.preview()).json();
    const input = f.input(token);
    for (const bad of [{ ...input, consent: false }, { ...input, profile: {} }]) {
      expect((await f.request('generate', bad)).status).toBe(400);
    }
    expect((await f.request('generate', input, 'other/en')).status).toBe(400);
    expect((await f.request('generate', input, 'private-user/ja')).status).toBe(400);
    expect(f.creates).toHaveLength(0);
    const res = await f.request('generate', input);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ guidance: output.guidance, requestId: input.requestId });
    expect(f.sent).toEqual([JSON.stringify(context)]);
    expect(f.creates[0]).toMatchObject({ tools: [], ephemeral: true, model: 'model-a' });
    expect(f.service.pending().items).toHaveLength(1);
    expect(f.service.library().items.filter(i => i.state === 'approved')).toHaveLength(3);
    expect((await f.request('generate', { ...input, requestId: 'again' })).status).toBe(400);
    expect(f.sent).toHaveLength(1);
    expect(f.events).toEqual(['close']);
  } finally { f.db.close(); }
});

for (const when of ['before', 'during', 'invalid', 'switched', 'unsupported'] as const) {
  it('rejects changed evidence or bad guidance atomically (' + when + ')', async () => {
    const f = await setup();
    try {
      const { token } = await (await f.preview()).json();
      if (when === 'switched') await f.repo.updateLearnerProfile('private-user', {
        targetLanguage: 'ja', studyGoal: 'JLPT_N3', learnerLevel: 'ADVANCED',
      });
      if (when === 'unsupported') f.control.output = JSON.stringify({
        ...output, guidance: { ...output.guidance, basis: 'retained' },
      });
      if (when === 'before') await f.submit(2);
      if (when === 'invalid') f.control.output = JSON.stringify({ ...output, guidance: { method: '', next: 'x' } });
      f.control.wait = when === 'during';
      const response = f.request('generate', f.input(token));
      if (when === 'during') {
        for (let i = 0; !f.sent.length && i < 100; i++) await Bun.sleep(5);
        await f.submit(2);
        f.finish();
      }
      expect((await response).status).toBe(400);
      expect(f.sent.length).toBe(when === 'before' || when === 'switched' ? 0 : 1);
      expect(f.service.pending().items).toHaveLength(0);
    } finally { f.db.close(); }
  });
}

for (const [label, guidance, explanation] of [
  ['Japanese guidance', { ...output.guidance, method: '本文の条件と選択肢を照らし合わせてください。' }, '核对时间。'],
  ['Korean guidance', { ...output.guidance, next: '다른 글을 읽어 보세요.' }, '核对时间。'],
  ['Japanese explanation', output.guidance, '本文に「午後七時に閉館します」とあるためです。'],
  ['different nonempty basis', { ...output.guidance, basis: 'independent' }, '核对时间。'],
] as const) {
  it('rejects ' + label + ' before committing a draft', async () => {
    const f = await setup();
    try {
      const { token } = await (await f.preview()).json();
      const q = output.questions[0]!;
      f.control.output = JSON.stringify({ guidance, questions: [{ ...q, content: { ...q.content, explanation } }] });
      expect((await f.request('generate', f.input(token))).status).toBe(400);
      expect(f.service.pending().items).toHaveLength(0);
      expect(f.sent).toHaveLength(1);
    } finally { f.db.close(); }
  });
}

it('accepts supporting phrases in Korean single quotation marks inside Chinese prose', async () => {
  const f = await setup('ko');
  try {
    const { token } = await (await f.preview()).json();
    const q = { ...output.questions[0]!, content: { ...output.questions[0]!.content,
      skillId: f.skillId, passage: '기차는 정오에 출발합니다.', prompt: '몇 시에 출발합니까?',
      options: ['정오', '오전 열 시'], explanation: '原文中的‘정오’表示中午。' },
      evidence: { kind: 'quote', quote: '정오' } };
    f.control.output = JSON.stringify({ ...output, questions: [q] });
    expect((await f.request('generate', f.input(token), f.scope)).status).toBe(200);
    expect(f.service.pending().items).toHaveLength(1);
  } finally { f.db.close(); }
});

for (const [explanation, message] of [
  ['Only an English explanation.', '缺少中文说明'],
  ['文中说九時に開きます，所以选 A。', '引号外出现日文假名或韩文'],
] as const) {
  it('distinguishes missing Chinese prose from unquoted target script · ' + message, async () => {
    const f = await setup();
    try {
      const { token } = await (await f.preview()).json();
      const q = output.questions[0]!;
      f.control.output = JSON.stringify({ ...output, questions: [{ ...q, content: { ...q.content, explanation } }] });
      const response = await f.request('generate', f.input(token));
      expect(response.status).toBe(400);
      const body = await response.text();
      expect(body).toContain('题目解析' + message);
      expect(body).not.toContain(explanation);
      expect(f.service.pending().items).toHaveLength(0);
      expect(f.sent).toHaveLength(1);
    } finally { f.db.close(); }
  });
}
