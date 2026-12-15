import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GradeSubjectiveQuizTool } from '../modules/practice/tools/grade-subjective-quiz.js';
import { isOk } from '@lexdistill/shared';

describe('Adaptive Quiz Tools (M4)', () => {
  let repo: DrizzleLearnerRepository;
  let gradeTool: GradeSubjectiveQuizTool;

  beforeEach(() => {
    repo = new DrizzleLearnerRepository(':memory:');
    gradeTool = new GradeSubjectiveQuizTool(repo);
  });

  afterEach(() => {
    repo.getRawDb().close();
  });

  describe('GradeSubjectiveQuizTool', () => {
    it('should grade perfect match as 100% correct with no mistake recorded', async () => {
      const res = await gradeTool.execute(
        {
          questionId: 'q_trans_01',
          prompt: '翻译：明天去图书馆。',
          standardAnswer: '明日図書館へ行きます。',
          userSubmission: '明日図書館へ行きます。',
          testedSkillId: 'jp.sentence.translation',
        },
        { userId: 'user_test', sessionId: 'sess_test' }
      );

      expect(isOk(res)).toBe(true);
      if (isOk(res)) {
        expect(res.value.isCorrect).toBe(true);
        expect(res.value.score).toBe(100);
        expect(res.value.mistakeRecorded).toBe(false);
      }

      const mistakesRes = await repo.getMistakes('user_test');
      expect(isOk(mistakesRes)).toBe(true);
      if (isOk(mistakesRes)) {
        expect(mistakesRes.value.length).toBe(0);
      }
    });

    it('should diagnose missing particle with mother tongue interference analysis and record mistake', async () => {
      const res = await gradeTool.execute(
        {
          questionId: 'q_trans_02',
          prompt: '翻译：在咖啡馆看书。',
          standardAnswer: 'カフェで本を読みます。',
          userSubmission: 'カフェ本を読みます。', // 漏掉了格助词「で」
          testedSkillId: 'jp.particle.ni_vs_de',
        },
        { userId: 'user_test', sessionId: 'sess_test' }
      );

      expect(isOk(res)).toBe(true);
      if (isOk(res)) {
        expect(res.value.isCorrect).toBe(false);
        expect(res.value.score).toBeLessThan(80);
        expect(res.value.errorDiagnosis?.category).toBe('PARTICLE');
        expect(res.value.errorDiagnosis?.motherTongueInterference).toContain('汉语是孤立语');
        expect(res.value.mistakeRecorded).toBe(true);
      }

      // 验证自动落库至 SQLite 错题本
      const mistakesRes = await repo.getMistakes('user_test');
      expect(isOk(mistakesRes)).toBe(true);
      if (isOk(mistakesRes)) {
        expect(mistakesRes.value.length).toBe(1);
        expect(mistakesRes.value[0]?.questionId).toBe('q_trans_02');
        expect(mistakesRes.value[0]?.lastUserSubmission).toBe('カフェ本を読みます。');
      }
    });

    it('should diagnose tense mismatch with mother tongue interference analysis', async () => {      const res = await gradeTool.execute(
        {
          questionId: 'q_trans_03',
          prompt: '翻译：昨天买了新书。',
          standardAnswer: '昨日新しい本を買いました。',
          userSubmission: '昨日新しい本を買う。', // 过去时漏变
          testedSkillId: 'jp.grammar.tense',
        },
        { userId: 'user_test', sessionId: 'sess_test' }
      );

      expect(isOk(res)).toBe(true);
      if (isOk(res)) {
        expect(res.value.isCorrect).toBe(false);
        expect(res.value.errorDiagnosis?.category).toBe('TENSE');
        expect(res.value.errorDiagnosis?.motherTongueInterference).toContain('中文通过副词');
      }
    });
  });
});
