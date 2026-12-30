import { lazy, type ReactElement } from 'react';
import type { Flashcard, LearnerProfile } from '@lexdistill/protocol';
import type { SupportedLanguage } from '../../utils/audio.js';
import type { StudyPanel } from './StudyNavigation.js';

const LocalAnki = lazy(() => import('./LocalAnki.js'));
const LocalDictionaryPackages = lazy(() => import('./LocalDictionaryPackages.js'));
const LocalQuestions = lazy(() => import('./LocalQuestions.js').then(m => ({ default: m.LocalQuestions })));
const LocalPlan = lazy(() => import('./LocalPlan.js').then(m => ({ default: m.LocalPlan })));
const PracticeQueueToCardsPanel = lazy(() => import('../PracticeQueueToCardsPanel.js').then(m => ({ default: m.PracticeQueueToCardsPanel })));
const CardDraftList = lazy(() => import('../CardDraftWorkbench.js').then(m => ({ default: m.CardDraftList })));
const RecentSearches = lazy(() => import('../dictionary/RecentSearches.js').then(m => ({ default: m.RecentSearches })));
const EncounteredTermsHeat = lazy(() => import('../EncounteredTermsHeat.js').then(m => ({ default: m.EncounteredTermsHeat })));
const LocalPracticePlans = lazy(() => import('./LocalPracticePlans.js'));
const LocalAssessments = lazy(() => import('./LocalAssessments.js'));
const LocalTextbooks = lazy(() => import('./LocalTextbooks.js'));
const LocalGeneration = lazy(() => import('./LocalGeneration.js'));
const LocalReading = lazy(() => import('./LocalReading.js'));
const LocalEvidence = lazy(() => import('./LocalEvidence.js'));
const LocalSpeech = lazy(() => import('./LocalSpeech.js'));
const LocalCurriculum = lazy(() => import('./LocalCurriculum.js').then(m => ({ default: m.LocalCurriculum })));
const VocabularyLibraryPanel = lazy(() => import('../VocabularyLibraryPanel.js').then(m => ({ default: m.VocabularyLibraryPanel })));
const LocalWordlists = lazy(() => import('../dictionary/LocalWordlists.js').then(m => ({ default: m.LocalWordlists })));
const LearningAnalysisPanel = lazy(() => import('../LearningAnalysisPanel.js').then(m => ({ default: m.LearningAnalysisPanel })));
const LocalSkillPanel = lazy(() => import('../learner-dashboard/SkillPanel.js').then(m => ({ default: m.LocalSkillPanel })));
const ActivityHistory = lazy(() => import('../StudyStreakHeatmap.js').then(m => ({ default: m.ActivityHistory })));
const MistakeSprintWorkbench = lazy(() =>
  import('../MistakeSprintWorkbench.js').then(module => ({ default: module.MistakeSprintWorkbench }))
);

export default function StudyPanelContent({ panel, profile, currentCard, speechLanguage }: {
  panel: Exclude<StudyPanel, 'review'>;
  profile: LearnerProfile;
  currentCard: Flashcard | undefined;
  speechLanguage: SupportedLanguage;
}): ReactElement {
  const { targetLanguage: language, userId } = profile;
  switch (panel) {
    case 'plan': return <LocalPlan profile={profile} />;
    case 'curriculum': return <LocalCurriculum language={language} />;
    case 'textbooks': return <LocalTextbooks language={language} userId={userId} />;
    case 'reading': return <LocalReading language={language} userId={userId} />;
    case 'vocabulary': return <VocabularyLibraryPanel language={language} offline />;
    case 'wordlists': return <LocalWordlists language={language} dailyGoal={profile.dailyGoalNewWords} />;
    case 'drafts': return <CardDraftList language={language} offline />;
    case 'searches': return <RecentSearches language={language} />;
    case 'terms': return <EncounteredTermsHeat language={language} offline />;
    case 'practice': return <PracticeQueueToCardsPanel language={language} />;
    case 'plans': return <LocalPracticePlans language={language} userId={userId} />;
    case 'mistakes': return <MistakeSprintWorkbench offlineLanguage={language} />;
    case 'questions': return <LocalQuestions language={language} />;
    case 'assessments': return <LocalAssessments language={language} userId={userId} />;
    case 'generation': return <LocalGeneration language={language} userId={userId} />;
    case 'evidence': return <LocalEvidence profile={profile} />;
    case 'skills': return <LocalSkillPanel language={language} userId={userId} />;
    case 'analysis': return <LearningAnalysisPanel userId={userId} language={language} offline />;
    case 'history': return <ActivityHistory profile={profile} mode="review" />;
    case 'speech': return <LocalSpeech lang={speechLanguage} />;
    case 'anki': return <LocalAnki language={language} currentCard={currentCard} />;
    case 'packages': return <LocalDictionaryPackages language={language} />;
  }
}
