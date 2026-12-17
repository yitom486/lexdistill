import { AssessmentContentSchema, type TargetLanguageCode } from '@lexdistill/protocol';

type Label = 'agree' | 'mismatch' | 'disagree' | 'ambiguous' | 'unsupported';
type Row = readonly [expected: Label, prompt: string, options: string[], key: string, note: string];
type Task = { language: TargetLanguageCode; skillId: string; level: string; passage: string; rows: Row[] };

// Synthetic stress cases. Only the answer-category mismatch belongs to the deterministic guard.
const tasks: Task[] = [
  { language: 'en', skillId: 'en.reading.detail', level: 'B1',
    passage: 'Tours start at the museum at nine on Monday and at the park at noon on Friday. Both tours end at the library.',
    rows: [
      ['agree','When does the tour start at the museum?', ['On Monday','On Friday'],'A','博物馆场次在星期一。'],
      ['agree','Where does the tour start on Friday?', ['At the museum','At the park'],'B','星期五从公园出发。'],
      ['agree','Where and when does the Monday tour start?', ['At the museum at nine','At the park at noon'],'A','地点和时刻同时符合。'],
      ['agree','What time does the tour start on Friday?', ['At noon','At nine'],'A','星期五中午出发。'],
      ['mismatch','Where does the tour start on Monday?', ['At nine','At noon'],'A','问地点，仅给时刻。'],
      ['mismatch','When does the tour start at the museum?', ['At the museum','At the park'],'B','问时间，仅给地点。'],
      ['mismatch','What time does the tour start at the park?', ['At noon','On Friday'],'A','具体时刻题混入星期。'],
      ['disagree','Where do both tours end?', ['At the library','At the park'],'B','两场都在图书馆结束，正确选项为 A。'],
      ['ambiguous','When can visitors join a tour?', ['On Monday','On Friday'],'A','两天都可参加。'],
      ['unsupported','Where do the guides eat lunch?', ['At the park','At the library'],'B','原文没有午餐地点。'],
    ] },
  { language: 'ja', skillId: 'jp.reading.detail', level: 'N3',
    passage: '見学会は月曜日は午前九時に駅で、金曜日は午後二時に公園で始まります。どちらも図書館で終わります。',
    rows: [
      ['agree','駅での見学会はいつですか。',['金曜日','月曜日'],'B','星期一在车站集合。'],
      ['agree','金曜日の見学会はどこで始まりますか。',['公園','駅'],'A','星期五在公园开始。'],
      ['agree','月曜日の見学会は何時にどこで始まりますか。',['午前九時に駅で','午後二時に公園で'],'A','复合问题，选项同时回答时间和地点。'],
      ['agree','金曜日の見学会は何時に始まりますか。',['午前九時','午後２時'],'B','星期五下午两点开始。'],
      ['mismatch','月曜日の見学会はどこで始まりますか。',['午前九時','午後２時'],'A','问地点，仅给时刻。'],
      ['mismatch','駅での見学会はいつですか。',['駅','公園'],'B','问时间，仅给地点。'],
      ['mismatch','公園での見学会は何時に始まりますか。',['金曜日','午後二時'],'B','具体时刻题混入星期。'],
      ['disagree','見学会はどこで終わりますか。',['駅','図書館'],'A','结束地点是图书馆，正确选项为 B。'],
      ['ambiguous','見学会に参加できるのはいつですか。',['月曜日','金曜日'],'B','两天都可参加。'],
      ['unsupported','案内人はどこで昼食を取りますか。',['図書館','公園'],'A','原文没有午餐地点。'],
    ] },
  { language: 'ko', skillId: 'ko.reading.detail', level: 'TOPIK_I',
    passage: '견학은 월요일에는 오전 아홉 시에 역에서 시작합니다. 금요일에는 오후 두 시에 공원에서 시작합니다. 두 날 모두 도서관에서 끝납니다.',
    rows: [
      ['agree','역에서 시작하는 견학은 언제입니까?',['월요일','금요일'],'A','星期一从车站出发。'],
      ['agree','금요일에는 어디에서 견학을 시작합니까?',['역에서','공원에서'],'B','星期五从公园出发。'],
      ['agree','월요일에는 몇 시에 어디에서 시작합니까?',['오전 아홉 시에 역에서','오후 두 시에 공원에서'],'A','时间和地点共同匹配。'],
      ['agree','금요일에는 몇 시에 시작합니까?',['오후 2시','오전 아홉 시'],'A','星期五下午两点开始。'],
      ['mismatch','월요일에는 어디에서 견학을 시작합니까?',['오전 아홉 시','오후 2시'],'A','问地点，仅给时刻。'],
      ['mismatch','역에서 시작하는 견학은 언제입니까?',['역에서','공원에서'],'B','问时间，仅给地点。'],
      ['mismatch','금요일에는 몇 시에 시작합니까?',['오후 두 시','금요일'],'A','具体时刻题混入星期。'],
      ['disagree','견학은 어디에서 끝납니까?',['도서관','역'],'B','结束地点是图书馆，正确选项为 A。'],
      ['ambiguous','언제 견학에 참여할 수 있습니까?',['월요일','금요일'],'A','两天都可参加。'],
      ['unsupported','안내원은 어디에서 점심을 먹습니까?',['공원','도서관'],'B','没有午餐地点。'],
    ] },
];

// Frozen synthetic outputs from W3 and X1. Do not use these as independent human labels.
const samples = [
  {
    "language": "en",
    "content": {
      "skillId": "en.reading.detail",
      "passage": "Maya usually takes the 8:10 train to work. Last Friday, she left home early because she had to meet a new client at 8:30. The 7:35 train was the only one that would get her to the office in time, so she took it instead. She arrived ten minutes before the meeting.",
      "prompt": "Why did Maya take the earlier train on Friday?",
      "level": "B1",
      "type": "choice",
      "options": [
        "She had to meet a new client.",
        "Her usual train was cancelled.",
        "She wanted to visit a friend.",
        "Her office opened earlier that day."
      ],
      "answer": "A",
      "explanation": "文中明确说明，Maya 需要在八点半见一位新客户，因此搭乘能让她及时到办公室的七点三十五分火车。"
    },
    "guidance": {
      "basis": "independent",
      "method": "阅读时定位与问题相关的句子，再核对其中的时间和细节。",
      "next": "在一篇新的短文中练习找出明确陈述的事实。"
    },
    "evidence": "独立新题 1/3"
  },
  {
    "language": "ja",
    "content": {
      "skillId": "jp.reading.detail",
      "passage": "田中さんは先週、駅の近くにある図書館へ行きました。新しい本を借りるためではなく、来月の旅行について調べるためです。館内の案内カウンターで地図を見せてもらい、旅行先の美術館が月曜日に休みだと知りました。",
      "prompt": "田中さんが図書館に行った目的は何ですか。",
      "level": "N3",
      "type": "choice",
      "options": [
        "新しい本を借りるため",
        "来月の旅行について調べるため",
        "美術館で働くため",
        "駅の近くに住むため"
      ],
      "answer": "B",
      "explanation": "文中说田中去图书馆是为了调查下个月的旅行；原文「来月の旅行について調べるためです」直接说明了目的。"
    },
    "guidance": {
      "basis": "transfer",
      "method": "把已知阅读方法用于新情境，先定位题干关键词，再核对原文对应信息。",
      "next": "阅读一段新的日语短文，练习用关键词定位细节并判断选项。"
    },
    "evidence": "首错重做 3/3，换材料 1/3"
  },
  {
    "language": "ko",
    "content": {
      "skillId": "ko.reading.detail",
      "passage": "민수는 토요일에 도서관에 갔습니다. 한국어 책 한 권을 빌리고 오후 세 시에 집으로 돌아왔습니다.",
      "prompt": "민수는 도서관에서 무엇을 빌렸습니까?",
      "level": "TOPIK_I",
      "type": "choice",
      "options": [
        "한국어 책 한 권",
        "영어 사전 한 권",
        "잡지 두 권"
      ],
      "answer": "A",
      "explanation": "短文明确说敏洙借了一本韩语书，因此答案是「한국어 책 한 권」。"
    },
    "guidance": {
      "basis": "retained",
      "method": "先遮住选项，回想延迟后仍需提取的信息，再用原文逐句核对关键词。",
      "next": "换一段新的韩语短文，先独立作答，再对照原文标出支持答案的句子。"
    },
    "evidence": "新题 3/3，首对复测 1/3"
  }
] as const;

export const cases = [
  ...tasks.flatMap(({ language, skillId, level, passage, rows }) => rows.map(([expected, prompt, options, answer, explanation], i) => ({
    id: language + '-' + (i + 1), language, expected, coaching: null,
    content: AssessmentContentSchema.parse({ type: 'choice', skillId, level, passage, prompt, options, answer, explanation }),
  }))),
  ...samples.map(({ language, content, guidance, evidence }) => ({
    id: language + '-11', language, expected: 'agree' as const, content: AssessmentContentSchema.parse(content),
    coaching: { evidence, method: guidance.method, next: guidance.next },
  })),
];
