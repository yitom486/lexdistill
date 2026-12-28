import { GeneratedQuestionSchema, toUiQuizType, type GeneratedQuestion } from '@lexdistill/protocol';
import type { QuizQuestionItem } from '../models/learning.js';

export function lessonQuiz(raw: unknown, category: string) {
  const parsed = GeneratedQuestionSchema.array().safeParse(raw);
  if (!parsed.success) throw new Error('课内题目格式有误，请重新出题。');
  const questions = parsed.data.filter(q => ['MULTIPLE_CHOICE', 'FILL_IN_BLANK', 'SENTENCE_REORDER'].includes(q.type));
  if (!questions.length) throw new Error('本课没有可用的客观题，请在练习队列查看其他题型。');
  return { questions, items: questions.map(q => ({ ...toQuizQuestionItem(q), category })) };
}

export function toQuizQuestionItem(question: GeneratedQuestion): QuizQuestionItem {
  return {
    id: question.id, type: toUiQuizType(question.type), category: question.testedSkillId,
    prompt: question.prompt, content: question.content, correctAnswer: question.correctAnswer,
    explanation: question.explanation, testedSkill: question.testedSkillId,
    difficultyTier: question.difficultyTier,
    ...(question.acceptableVariants ? { acceptableVariants: question.acceptableVariants } : {}),
    ...(question.reading ? { reading: question.reading } : {}),
    ...(question.type === 'SENTENCE_REORDER' ? { chunks: question.content.split(/\s+/).filter(Boolean) } : {}),
    ...(question.options ? { options: question.options.map((text, index) => ({ key: String.fromCharCode(65 + index), text })) } : {}),
  };
}
