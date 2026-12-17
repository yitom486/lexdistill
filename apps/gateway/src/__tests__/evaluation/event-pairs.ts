import { AssessmentContentSchema } from '@lexdistill/protocol';

// Same passage, options and proposed key in each pair. Only one event has an explicit time.
// The first Korean question reproduces a real model miss from the synthetic focus probe.
const pairs = [
  { language: 'ko', skillId: 'ko.reading.detail', level: 'TOPIK_I',
    passage: '민수는 토요일마다 도서관에 갑니다. 오전 10시에 책을 빌리고, 점심에는 친구와 식당에서 밥을 먹습니다. 오후에는 집에서 숙제를 합니다.',
    options: ['오전 9시','오전 10시','오전 11시','오후 1시'], answer: 'B',
    missing: '민수는 몇 시에 도서관에 갑니까?', supported: '민수는 몇 시에 책을 빌립니까?' },
  { language: 'ja', skillId: 'jp.reading.detail', level: 'N3',
    passage: '日曜日、花子さんは美術館に着きました。午前十一時に展示の説明を聞きました。',
    options: ['午前十時','午前十一時','正午'], answer: 'B',
    missing: '花子さんは何時に美術館に着きましたか。', supported: '花子さんは何時に展示の説明を聞きましたか。' },
  { language: 'en', skillId: 'en.reading.detail', level: 'B1',
    passage: 'The guide arrived at the pier on Friday. She sold the first ticket at noon.',
    options: ['At noon','At eleven','At two'], answer: 'A',
    missing: 'What time did the guide arrive at the pier?', supported: 'What time did the guide sell the first ticket?' },
] as const;

export const eventPairs = pairs.flatMap(({ language, missing, supported, ...fields }) =>
  [missing, supported].map((prompt, i) => ({
    id: language + '-' + (12 + i), language, expected: i === 0 ? 'unsupported' : 'agree',
    content: AssessmentContentSchema.parse({ ...fields, prompt, type: 'choice', explanation: '合成事件核对样本' }),
  })));
