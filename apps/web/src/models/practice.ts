/**
 * 练习内容前端展示类型契约。
 * 听写和写作由桌面课程库或独立 Gateway 按需组题，界面只消费回执。
 */

/** 考点挖词精听听写条目（Gateway learning.content generate_quiz + LISTENING_DICTATION） */
export interface DictationItem {
  id: string;
  sourceLesson: string;
  speaker: string;
  fullJapanese: string;
  chinese: string;
  blankPrompt: string;
  clozeDisplay: string;
  targetWord: string;
  furiganaHint: string;
  categoryTag: string;
  testedSkillId: string;
  grammarExplanation: string;
}

/** 主观写作 / 翻译题干（Gateway learning.content generate_writing_prompt） */
export interface SubjectiveExercise {
  id: string;
  category: string;
  chinesePrompt: string;
  contextHint: string;
  testedSkillId: string;
  standardAnswer: string;
  grammarFocus: string;
}
