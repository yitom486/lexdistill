import type { ReadingQuestion, ReadingPassageSet } from '@lexdistill/protocol';
import { buildEnglishAiReadingPrompt, buildKoreanAiReadingPrompt } from './content-language-policy.js';

/** The desktop catalog embeds these same fixed passages and questions at build time. */
export function readingTemplate({
  language,
  difficulty,
  topic,
  newSetId,
}: {
  language: ReadingPassageSet['language'];
  difficulty: number;
  topic: string;
  newSetId: string;
}) {
  let title: string, bodyText: string, sourceLabel: string, questions: ReadingQuestion[];
  if (language === 'JA') {
    sourceLabel = `本地模板 · 难度 Lv.${difficulty} / 主题: ${topic}`;
    title = `${topic}に関する日々の観察と学び`;
    bodyText = `私たちの生活において、${topic}は常に身近で重要な役割を果たしています。毎日の慌ただしい時間の中でも、少し立ち止まって周囲を見渡すと、新しい気づきや発見がたくさんあります。

例えば、昨日出会った出来事について考えてみましょう。最初は些細なことのように見えても、注意深く観察してみると、これまで知らなかった工夫や人々の温かさに気づくことができます。

言葉を学ぶことも、まさにこれと同じです。日々の小さな発見を大切に積み重ねていくことで、表現力や理解力は少しずつ深まっていきます。これからも好奇心を持って、新しい世界を探求していきたいものです。`;
    questions = [
      {
        id: `${newSetId}_q1`,
        prompt: `筆者は${topic}についてどのように述べていますか。`,
        options: [
          { key: 'A', text: '些細に見えることの中にも新しい気づきや工夫がある' },
          { key: 'B', text: '忙しいときは一切周囲を観察してはならない' },
          { key: 'C', text: '日常生活には何の学びも存在しない' },
          { key: 'D', text: '過去の経験はすべて忘れるべきである' },
        ],
        correctAnswer: 'A',
        explanation: '第1・第2段落で些細なことの中にある新しい気づきや工夫について述べられている。',
      },
      {
        id: `${newSetId}_q2`,
        prompt: `筆者は言葉の学びを何にたとえていますか。`,
        options: [
          { key: 'A', text: '一度きりの大勝負' },
          { key: 'B', text: '日々の小さな発見と積み重ね' },
          { key: 'C', text: '他者との終わりのない激しい競争' },
          { key: 'D', text: '完全に自動化された機械の動作' },
        ],
        correctAnswer: 'B',
        explanation: '第3段落「日々の小さな発見を大切に積み重ねていくこと」と合致。',
      },
    ];
  } else if (language === 'KO') {
    const koPrompt = buildKoreanAiReadingPrompt({ topic, difficulty });
    title = koPrompt.title;
    bodyText = koPrompt.body;
    sourceLabel = koPrompt.sourceLabel;
    questions = [
      {
        id: `${newSetId}_q1`,
        prompt: '글의 중심 내용으로 가장 알맞은 것은 무엇입니까?',
        options: [
          { key: 'A', text: '사소해 보이는 일상에서도 새로운 발견과 노력이 있다' },
          { key: 'B', text: '바쁠 때는 주변을 전혀 살펴보지 말아야 한다' },
          { key: 'C', text: '일상생활에는 배울 것이 전혀 없다' },
          { key: 'D', text: '과거의 경험은 모두 잊어야 한다' },
        ],
        correctAnswer: 'A',
        explanation: '첫째 문단과 둘째 문단에 작은 일 속의 새로운 발견과 사람들의 노력이 나와 있습니다.',
      },
      {
        id: `${newSetId}_q2`,
        prompt: '이 글의 내용과 같은 것은 무엇입니까?',
        options: [
          { key: 'A', text: '매일 조금씩 쌓으면 한국어 실력이 좋아진다' },
          { key: 'B', text: '한국어 공부는 한 번의 큰 시험으로 끝난다' },
          { key: 'C', text: '호기심을 가져도 새로운 세계를 알 수 없다' },
          { key: 'D', text: '작은 발견은 소중히 여기지 않아도 된다' },
        ],
        correctAnswer: 'A',
        explanation:
          '셋째 문단에 ‘매일 조금씩 새로운 표현을 쌓으면 읽기 실력과 표현력이 점점 좋아집니다’라고 나와 있습니다.',
      },
    ];
  } else {
    // EN：CET / 考研向精读骨架
    const enPrompt = buildEnglishAiReadingPrompt({ topic, difficulty });
    title = enPrompt.title;
    bodyText = enPrompt.body;
    sourceLabel = enPrompt.sourceLabel;
    questions = [
      {
        id: `${newSetId}_q1`,
        prompt: `What writing habit does the passage urge Chinese learners to avoid when discussing ${topic}?`,
        options: [
          {
            key: 'A',
            text: 'Translating Chinese word order directly instead of natural SVO patterns',
          },
          { key: 'B', text: 'Using discourse markers such as however and therefore' },
          { key: 'C', text: 'Stating a clear claim in the opening paragraph' },
          { key: 'D', text: 'Checking articles (a/an/the) before finishing' },
        ],
        correctAnswer: 'A',
        explanation:
          'The first body paragraph warns against Chinglish word order and prefers subject–verb–object.',
      },
      {
        id: `${newSetId}_q2`,
        prompt: 'Which sentence pattern is recommended for contrasting two viewpoints?',
        options: [
          { key: 'A', text: '“people think… people also think…”' },
          { key: 'B', text: '“While some argue that…, others contend that…”' },
          { key: 'C', text: 'Listing events without a main idea' },
          { key: 'D', text: 'Avoiding concrete examples entirely' },
        ],
        correctAnswer: 'B',
        explanation: 'Paragraph 2 highlights the CET/Kaoyan-friendly contrast frame with While some… others…',
      },
    ];
  }

  return { title, body: bodyText, sourceLabel, questions };
}
