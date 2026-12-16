import type { SchemaMigration } from './types.js';

const statements = [
  'ALTER TABLE learner_language_profiles ADD COLUMN conversation_goal INTEGER NOT NULL DEFAULT 0 CHECK(conversation_goal IN (0,1))',
  'ALTER TABLE learner_language_profiles ADD COLUMN exam_target_score REAL',
  'ALTER TABLE learner_language_profiles ADD COLUMN exam_date TEXT',
  "UPDATE learner_language_profiles SET conversation_goal = 1 WHERE study_goal = 'DAILY_CONVERSATION'",
];

export const languageGoalsMigration: SchemaMigration = {
  version: 3, name: 'language-goals', statements, sql: statements.join(';\n'),
};
