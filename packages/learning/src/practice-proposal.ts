import type { PracticeBlockSpec } from '@lexdistill/protocol';
import type { AnalysisSnapshot } from './analysis-snapshot.js';

export type ProposalInputs = Pick<AnalysisSnapshot, 'dueCardsCount' | 'unresolvedMistakesCount'> & {
  weaknesses: Pick<AnalysisSnapshot['weaknesses'][number], 'skillId'>[];
};

type Language = 'en' | 'ja' | 'ko';

/** Shared with the embedded desktop catalog. This contains no learner data. */
export function practiceProposalRules(language: Language) {
  const label = { en: '英语', ja: '日语', ko: '韩语' }[language];
  return {
    suggestedName: label + '智能建议计划',
    weaknessLimit: 2,
    quiz: {
      kind: 'QUIZ',
      count: 5,
      difficulty: 3,
      gradingMode: 'AUTO_IMMEDIATE',
      vocabularySource: 'TOPIC_WORDS',
    },
    review: {
      kind: 'VOCAB_REVIEW',
      difficulty: 3,
      gradingMode: 'AUTO_IMMEDIATE',
      vocabularySource: 'DUE_CARDS',
    },
    reviewRange: [5, 10],
    translation: {
      kind: 'TRANSLATION',
      difficulty: 3,
      gradingMode: 'AI_BATCH',
      translationDirection: { sourceLanguage: 'zh', targetLanguage: language },
    },
    mistakeRange: [3, 5],
    mistakesPerItem: 2,
    vocabulary: {
      kind: 'VOCAB_NEW',
      count: 10,
      difficulty: 2,
      gradingMode: 'AUTO_IMMEDIATE',
      vocabularySource: 'TOPIC_WORDS',
    },
  } as const;
}

/** A preview only. Each caller owns its confirmation process. */
export function proposeTemplateFromSnapshot(
  snapshot: ProposalInputs,
  language: Language
): { suggestedName: string; blocks: PracticeBlockSpec[] } {
  const rules = practiceProposalRules(language);
  const blocks: PracticeBlockSpec[] = [];
  const blockId = () => 'blk-' + (blocks.length + 1);
  for (const { skillId } of snapshot.weaknesses.slice(0, rules.weaknessLimit)) {
    blocks.push({ id: blockId(), ...rules.quiz, skillIds: [skillId] });
  }
  const clamp = (value: number, [min, max]: readonly [number, number]) => Math.min(max, Math.max(min, value));
  if (snapshot.dueCardsCount > 0) {
    blocks.push({ id: blockId(), ...rules.review, count: clamp(snapshot.dueCardsCount, rules.reviewRange) });
  }
  if (snapshot.unresolvedMistakesCount > 0) {
    const count = Math.ceil(snapshot.unresolvedMistakesCount / rules.mistakesPerItem);
    blocks.push({ id: blockId(), ...rules.translation, count: clamp(count, rules.mistakeRange) });
  }
  blocks.push({ id: blockId(), ...rules.vocabulary });
  return { suggestedName: rules.suggestedName, blocks };
}
