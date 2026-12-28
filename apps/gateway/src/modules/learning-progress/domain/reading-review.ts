import { ReadingReviewSchema, type ReadingQuestion, type SubmitReadingPractice } from '@lexdistill/protocol';

export const readingTransfer = {
  focus: 'evidence',
  prompt: '市立図書館は「来月から日曜日も開館する予定です。開始日は決まり次第お知らせします」と発表した。今、同僚にどう伝える？',
  options: [
    { key: 'A', text: '今週の日曜日から必ず開いているよ。' },
    { key: 'B', text: '日曜日の開館は中止になったよ。' },
    { key: 'C', text: '来月からの予定だけど、開始日はまだ確認できないよ。' },
  ],
  correctAnswer: 'C',
  explanation: '「予定」是计划。「決まり次第」说明具体日期还要等通知，无法推断本周开放或计划取消。',
} satisfies Omit<ReadingQuestion, 'id'>;

export function planReadingReview(input: SubmitReadingPractice, questions: ReadingQuestion[], day: string) {
  const index = questions.findIndex((q, i) => q.focus === 'evidence' && q.correctAnswer !== input.answers[i]);
  return index < 0 ? undefined : ReadingReviewSchema.parse({
    setId: input.setId, round: input.round, day, index, selected: input.answers[index],
    question: { ...readingTransfer, id: input.setId + '-transfer-' + input.round },
  });
}
