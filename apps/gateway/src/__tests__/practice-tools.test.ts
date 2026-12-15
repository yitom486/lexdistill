import { describe, it, expect, beforeEach } from 'bun:test';
import { isOk } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { LearningAssessTool } from '../modules/practice/tools/learning-assess-tool.js';
import { LearningPlanTool } from '../transport/tools/learning-plan-tool.js';
import type { PracticeBlockSpec, PracticePlanTemplate } from '@lexdistill/protocol';

describe('P5 PhaseB practice tools', () => {
  let repo: DrizzleLearnerRepository;
  let assess: LearningAssessTool;
  let plan: LearningPlanTool;
  const userId = 'p5b_user_01';

  beforeEach(() => {
    repo = new DrizzleLearnerRepository(':memory:');
    assess = new LearningAssessTool(repo);
    plan = new LearningPlanTool(repo);
  });

  function quizBlock(): PracticeBlockSpec {
    return { id: 'b1', kind: 'QUIZ', count: 2, gradingMode: 'AUTO_IMMEDIATE' };
  }
  function translationBlock(): PracticeBlockSpec {
    return {
      id: 'b2',
      kind: 'TRANSLATION',
      count: 2,
      gradingMode: 'AI_BATCH',
      translationDirection: { sourceLanguage: 'zh', targetLanguage: 'en' },
    };
  }
  function tpl(overrides: Partial<PracticePlanTemplate> & { blocks: PracticeBlockSpec[] }): PracticePlanTemplate {
    return {
      id: 'tpl_1',
      userId,
      language: 'en',
      name: '晚间 35 分钟',
      enabled: true,
      revision: 0,
      createdAt: '2026-09-05T00:00:00.000Z',
      updatedAt: '2026-09-05T00:00:00.000Z',
      ...overrides,
    };
  }

  describe('learning.plan P5 read-only actions', () => {
    it('list_templates / get_template / preview_template / get_today_run', async () => {
      await repo.savePracticePlanTemplate(tpl({ blocks: [quizBlock()] }));
      const listRes = await plan.execute(
        { action: 'list_templates', language: 'en' },
        { userId, sessionId: 's1' }
      );
      expect(isOk(listRes)).toBe(true);
      if (!isOk(listRes)) return;
      expect((listRes.value as PracticePlanTemplate[]).length).toBe(1);

      const getRes = await plan.execute(
        { action: 'get_template', templateId: 'tpl_1' },
        { userId, sessionId: 's1' }
      );
      expect(isOk(getRes)).toBe(true);

      const previewRes = await plan.execute(
        { action: 'preview_template', blocks: [quizBlock(), translationBlock()] },
        { userId, sessionId: 's1' }
      );
      expect(isOk(previewRes)).toBe(true);
      if (!isOk(previewRes)) return;
      const preview = previewRes.value as { totalQuestions: number; aiGradingCount: number; estimatedMinutes: number };
      expect(preview.totalQuestions).toBe(4);
      expect(preview.aiGradingCount).toBe(2);
      expect(preview.estimatedMinutes).toBeGreaterThan(0);
    });
  });

  describe('learning.assess grade_batch', () => {
    it('returns per-item aligned results + summary', async () => {
      const res = await assess.execute(
        {
          action: 'grade_batch',
          items: [
            { itemId: 'q1', prompt: '翻译', standardAnswer: 'I am a student.', userSubmission: 'I am a student.' },
            { itemId: 'q2', prompt: '翻译', standardAnswer: 'She likes tea.', userSubmission: 'She like tea' },
          ],
        },
        { userId, sessionId: 's1' }
      );
      expect(isOk(res)).toBe(true);
      if (!isOk(res)) return;
      const out = res.value as { results: Array<{ itemId: string; grading: { isCorrect: boolean } }>; summary: { total: number; correct: number; averageScore: number; commonIssues: string[] } };
      expect(out.results.length).toBe(2);
      expect(out.results[0]!.itemId).toBe('q1');
      expect(out.results[0]!.grading.isCorrect).toBe(true);
      expect(out.summary.total).toBe(2);
      expect(out.summary.correct).toBe(1);
    });
  });
});
