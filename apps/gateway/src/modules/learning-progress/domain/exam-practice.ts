import { type ExamItem, type ExamCommand, type ExamReceipt, ExamReceiptSchema } from '@lexdistill/protocol';
import { BusinessError } from '@lexdistill/shared';

type Question = { item: Extract<ExamItem, { kind: 'objective' }>; answerIndex: number; basis: string }
  | { item: Extract<ExamItem, { kind: 'reflective' }> };

// Original micro-tasks. Change the ID whenever material, rubric or key changes.
export const examQuestions: readonly Question[] = [
  {
    item: {
      id: 'ielts-reading-park-v1', goal: 'IELTS', kind: 'objective', skill: 'reading',
      title: '阅读 · 信息判断', skillFocus: '区分原文反驳与原文未提及',
      prompt: 'In May, researchers installed twelve sensors in the park. Each recorded the air temperature every ten minutes. The team published its first report in July.\n\nStatement: The sensors were powered by solar panels.',
      options: ['True', 'False', 'Not Given'],
    },
    answerIndex: 2, basis: '原文交代了传感器的数量、记录频率和报告时间，没有交代供电方式。缺少证据时应选 Not Given，只有明确矛盾时才选 False。',
  },
  {
    item: {
      id: 'ielts-listening-tour-v1', goal: 'IELTS', kind: 'objective', skill: 'listening',
      title: '听力 · 单项选择', skillFocus: '识别更正后的时间，排除相邻事件',
      prompt: 'When should visitors meet their guide?',
      script: 'Your ticket says nine fifteen, but we have moved the meeting time to nine forty. Please meet your guide by the museum entrance then. The tour itself starts at ten.',
      options: ['9:15', '9:40', '10:00'],
    },
    answerIndex: 1, basis: 'but 后面的 nine forty 是更正后的集合时间。九点一刻是旧票面时间，十点才正式开始参观。',
  },
  {
    item: {
      id: 'ielts-writing-library-v1', goal: 'IELTS', kind: 'reflective', skill: 'writing',
      title: '写作 · Task 2 论证段', skillFocus: '用一个具体例子支持立场，练习一个段落',
      prompt: 'Some people think libraries should spend more on public workshops than on new books. To what extent do you agree or disagree? Write one body paragraph.',
      criteria: ['回应任务 · 观点是否回应了经费如何分配，例子能否支持观点？',
        '连贯与衔接 · 从理由到例子再到结论，读者能否跟上推理？',
        '词汇 · 经费、受益群体和活动效果是否表述准确？',
        '语法 · 比较结构的两端是否平行，主谓是否一致？'],
    },
  },
  {
    item: {
      id: 'ielts-speaking-place-v1', goal: 'IELTS', kind: 'reflective', skill: 'speaking',
      title: '口语 · Part 1 日常问答', skillFocus: '用理由和细节展开简短回答',
      prompt: 'Where do you usually go to relax after a busy day? Why do you like that place?',
      criteria: ['流利与连贯 · 回听时能否跟上地点、原因和细节？',
        '词汇 · 能否用具体的动作或感受描述放松的过程？',
        '语法 · 讲习惯和举例时，时态切换是否清楚？',
        '发音 · 回听时哪些关键词难以听清？请记下原词再练。'],
    },
  },
  {
    item: {
      id: 'n2-vocabulary-v1', goal: 'JLPT_N2', kind: 'objective', skill: 'vocabulary',
      title: '词汇 · 近义替换', skillFocus: '结合语境选择意思最接近的表达',
      prompt: '部長は新しい提案に「難色を示した」。\n「難色を示した」に最も近い意味はどれか。',
      options: ['すぐに承認した', '詳しい説明を求めた', '費用を見積もった', '賛成しにくいという態度を見せた'],
    },
    answerIndex: 3, basis: '難色を示す 表示对提案持保留或反对态度。要求说明并不一定表示不赞成。',
  },
  {
    item: {
      id: 'n2-grammar-v1', goal: 'JLPT_N2', kind: 'objective', skill: 'grammar',
      title: '语法 · 句子填空', skillFocus: '识别与预期相反的转折关系',
      prompt: 'この店は駅から遠い（　）、いつも客でいっぱいだ。',
      options: ['にもかかわらず', 'おかげで', 'に決まっている', 'ことにした'],
    },
    answerIndex: 0, basis: '駅から遠い 和 客でいっぱい 是与预期相反的两件事。にもかかわらず 表示尽管如此，おかげで 通常引出有利原因。',
  },
  {
    item: {
      id: 'n2-reading-notice-v1', goal: 'JLPT_N2', kind: 'objective', skill: 'reading',
      title: '阅读 · 信息检索', skillFocus: '从通知中定位适用时段和例外条件',
      prompt: '市民会館からのお知らせ\n改修工事のため、来月は平日の午後のみ会議室を利用できます。土曜日は終日利用できませんが、日曜日に限り午前中も午後も利用できます。\n\n来月、午前中に会議室を使えるのはいつか。',
      options: ['平日だけ', '土曜日だけ', '日曜日だけ', '土曜日と日曜日'],
    },
    answerIndex: 2, basis: '日曜日に限り 表明只有周日上下午都可用。平日只有下午开放，周六全天关闭。',
  },
  {
    item: {
      id: 'n2-listening-report-v1', goal: 'JLPT_N2', kind: 'objective', skill: 'listening',
      title: '听力 · 课题理解', skillFocus: '分辨已完成事项、分工与下一步动作',
      prompt: '指示を受けた人は、このあとまず何をしますか。',
      script: '会議の資料ですが、印刷はもう済んでいます。封筒は私が用意しますから、先に出席者の名前を確認してください。それが終わったら、資料を封筒に入れてください。',
      options: ['資料を印刷する', '出席者の名前を確認する', '封筒を用意する', '資料を封筒に入れる'],
    },
    answerIndex: 1, basis: '先に 指明先核对出席者姓名。印刷已结束，信封由说话者准备，装袋在核对之后。',
  },
];

export function assessExam(question: Question, command: ExamCommand): ExamReceipt {
  const { item } = question;
  const { response, round } = command;
  const snapshot = { item, round, response, answeredAt: new Date().toISOString() };
  if ('answerIndex' in question && response.type === 'choice' && response.index < question.item.options.length) {
    return ExamReceiptSchema.parse({ ...snapshot, result: {
      type: 'key', answerIndex: question.answerIndex, correct: response.index === question.answerIndex, basis: question.basis,
    } });
  }
  if (item.kind === 'reflective' && response.type === 'reflection') {
    return ExamReceiptSchema.parse({ ...snapshot, result: { type: 'self', basis: item.criteria[response.criterion] } });
  }
  throw new BusinessError('E_EXAM_ANSWER', '回答与题型不匹配，请检查后重新提交。', 'VALIDATION');
}
