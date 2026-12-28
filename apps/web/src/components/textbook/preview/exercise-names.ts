import type { TextbookLearningContent } from '@lexdistill/document-model';

type Exercise = TextbookLearningContent['exercises'][number];
export const exerciseNames: Record<Exercise['type'], string> = {
  CHOICE: '单选', MULTI_CHOICE: '多选', FILL_BLANK: '填空', TRANSLATION: '翻译',
  ORDERING: '排序', MATCHING: '配对', SHORT_ANSWER: '简答', WRITING: '写作',
};
