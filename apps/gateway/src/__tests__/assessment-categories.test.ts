import { expect, it } from 'bun:test';
import { choiceConflict } from '../modules/learning-progress/assessment/choice-quality.js';
import { modelFixture, testModelChoice } from './assessment-model-fixture.js';
import { cases } from './evaluation/questions.js';

for (const { id, expected, content } of cases) {
  it('checks only the direct answer category · ' + id, () => {
    expect(Boolean(choiceConflict(content))).toBe(expected === 'mismatch');
  });
}

for (const [language, prompt, options] of [
  ['ja','いつ、どこで集合しますか。',['午前九時','駅']],
  ['ko','언제, 어디에서 만납니까?',['오전 아홉 시','역']],
  ['ja','見学会は何時間ですか。',['月曜日','金曜日']],
  ['ja','いつも駅で会うのは誰ですか。',['駅','公園']],
  ['ja','朝の見学会はどこで始まりますか。',['九時に駅で','午後二時に公園で']],
  ['ko','몇 시간 동안 일합니까?',['월요일','금요일']],
  ['ko','견학은 언제나 재미있습니까?',['도서관','공원']],
  ['ko','어디에서 시작합니까?',['오전 아홉 시에 역에서','오후 두 시에 공원에서']],
] as const) {
  it('defers indirect phrases, durations and qualified answers · ' + prompt, () => {
    const example = cases.find(c => c.language === language)!.content;
    if (example.type !== 'choice') throw new Error('需要单选题');
    expect(choiceConflict({ ...example, prompt, options: [...options] })).toBeNull();
  });
}

for (const language of ['ja','ko'] as const) {
  it('rejects a mismatched draft before storage and leaves valid ' + language + ' items pending', async () => {
    const f = modelFixture();
    try {
      const generate = async (id: string) => {
        const q = cases.find(c => c.id === language + '-' + id)!.content;
        const scope = 'private-user/' + language;
        const material = { label: 'synthetic', url: null, rights: 'original', type: 'choice', text: q.passage };
        const { token } = await (await f.request('material/preview', material, scope)).json();
        f.control.output = JSON.stringify({ questions: [{ content: { ...q, passage: null, level: null },
          evidence: { kind: 'quote', quote: q.passage } }] });
        return f.request('generate', { token, material, consent: true, requestId: 'q' + id, model: testModelChoice }, scope);
      };
      const service = f.repo.assessment('private-user', language);
      const rejected = await generate('5');
      expect(rejected.status).toBe(400);
      expect(await rejected.text()).toContain('题干问地点');
      expect(service.library().items).toHaveLength(0);
      expect((await generate('2')).status).toBe(200);
      expect(service.pending().items).toHaveLength(1);
    } finally { f.db.close(); }
  });
}
