import { suggestPreset } from '../../modules/question-generation/suggest.js';
import { eq } from 'drizzle-orm';
import { isOk, BusinessError } from '@lexdistill/shared';
import { learnerProfiles } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../persistence/repo-context.js';

export function createGenerationRepository(deps: RepoDeps) {
  return {
    async suggestGenerationPreset(userId: string, language?: string) {
      if (!userId.trim()) throw new BusinessError('E_GENERATION_SCOPE', '任务归属不正确', 'SECURITY');
      const [profile] = await deps.db
        .select({ targetLanguage: learnerProfiles.targetLanguage })
        .from(learnerProfiles)
        .where(eq(learnerProfiles.userId, userId))
        .limit(1);
      const track =
        language === 'ja' || language === 'ko' || language === 'en'
          ? language
          : profile?.targetLanguage === 'ja' || profile?.targetLanguage === 'ko'
            ? profile.targetLanguage
            : 'en';
      const mistakes = await deps.repo.getMistakes(userId, { resolved: false, language: track });
      if (!isOk(mistakes)) throw mistakes.error;
      const course = deps.sqlite
        .query('SELECT count(*) AS n FROM documents WHERE user_id=? AND language=?')
        .get(userId, track) as { n: number };
      return suggestPreset({
        requestedLanguage: language === 'ja' || language === 'ko' || language === 'en' ? language : undefined,
        profileLanguage: profile?.targetLanguage ?? null,
        unresolvedMistakeSkillIds: mistakes.value
          .map((entry) => entry.question.testedSkillId)
          .filter((skill): skill is string => typeof skill === 'string'),
        textbookCount: course.n,
      });
    },
  };
}
