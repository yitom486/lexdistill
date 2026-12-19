export interface CardSeed {
  id: string;
  type: string;
  front: string;
  back: string;
  phonetic?: string | null;
  audioUrl?: string | null;
  tags: string[];
  exampleJp?: string;
  exampleHighlight?: string;
  exampleZh?: string;
}

/**
 * 官方精选出厂 FSRS 示范卡片（克制保留 2 张初始待学范例，初始复习次数为 0）。
 * 零基础第一印象：必须 N5 起步（此前 約束/おかげで 为 N3，新人 Day-1 见到即劝退）。
 * id 保持稳定（card_01/card_02），老用户存量卡不受影响。
 */
export const INITIAL_CARD_SEEDS: CardSeed[] = [
  {
    id: 'card_01',
    type: 'VOCAB',
    front: '食べる',
    phonetic: 'たべる',
    back: '吃',
    tags: ['N5', '核心词汇'],
    exampleJp: 'ごはんを食べます。',
    exampleHighlight: '食べます',
    exampleZh: '我吃饭。',
  },
  {
    id: 'card_02',
    type: 'GRAMMAR',
    front: '～は～です',
    phonetic: '',
    back: '判断句：A 是 B',
    tags: ['N5', '基本句型'],
    exampleJp: '私は学生です。',
    exampleHighlight: 'は',
    exampleZh: '我是学生。',
  },
];

/**
 * 官方精选出厂英语 FSRS 示范卡片（入门可感范例；此前 ambiguity/subtle 为六级/考研词）。
 * id 保持稳定（card_en_01/card_en_02），老用户存量卡不受影响。
 */
export const INITIAL_EN_CARD_SEEDS: CardSeed[] = [
  {
    id: 'card_en_01',
    type: 'VOCAB',
    front: 'water',
    phonetic: '/ˈwɔːtər/',
    back: 'n. 水',
    tags: ['入门', '核心词汇'],
    exampleJp: 'I drink water every day.',
    exampleHighlight: 'water',
    exampleZh: '我每天喝水。',
  },
  {
    id: 'card_en_02',
    type: 'VOCAB',
    front: 'happy',
    phonetic: '/ˈhæpi/',
    back: 'adj. 高兴的',
    tags: ['入门', '核心形容词'],
    exampleJp: 'The children are happy today.',
    exampleHighlight: 'happy',
    exampleZh: '孩子们今天很高兴。',
  },
];
