import type { LearnerProfile } from '@lexdistill/protocol';
import { PracticeRecords } from '../assessment/PracticeRecords.js';
import { ExamPracticeCard } from '../exam/ExamPracticeCard.js';

export default function LocalEvidence({ profile }: { profile: LearnerProfile }) {
  const { userId, targetLanguage: language, studyGoal } = profile;
  return (
    <section className="space-y-4 text-ink" aria-label="练习记录">
      <ExamPracticeCard userId={userId} goal={studyGoal} offline />
      <PracticeRecords key={JSON.stringify([userId, language])} scope={{ userId, language }} />
    </section>
  );
}
