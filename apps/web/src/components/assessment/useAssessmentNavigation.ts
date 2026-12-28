import { useRef } from 'react';
import { useStudySessionStore } from '../../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { useOpenAssessment, type AssessmentScope } from '../../queries/assessment.js';
import { generateId } from '@lexdistill/shared';
import type { OpenAssessment, RecommendedPractice } from '@lexdistill/protocol';

export function useAssessmentNavigation(scope: AssessmentScope, onOpen?: (id: string) => void) {
  const position = useStudySessionStore(s => s.assessmentPosition);
  const open = useOpenAssessment(scope);
  const active = position?.userId === scope.userId && position.language === scope.language ? position : null;
  const currentScope = () => {
    const { profile } = useUserProfileStore.getState();
    return profile.userId === scope.userId && profile.targetLanguage === scope.language;
  };
  const report = () => {
    if (currentScope()) useStudySessionStore.getState().setActiveTab('RADAR');
  };
  const go = (id: string | null, ordinal = 0) => {
    if (!currentScope()) return;
    useStudySessionStore.setState({ activeTab: 'ASSESSMENT', assessmentPosition: { userId: scope.userId, language: scope.language, id, ordinal }, planIntent: null, writingResume: null });
  };
  // Keep the original operation id when the same selection is retried after a lost receipt.
  const outstanding = useRef<{ key: string; request: OpenAssessment } | null>(null);
  const start = (request: OpenAssessment) => {
    if (open.isPending) return;
    const selection = request.mode === 'check' ? request.repeatPaperId : 'practiceToken' in request ? request.practiceToken : 'origins' in request ? request.origins : request.coverageToken;
    const key = JSON.stringify([scope.userId, scope.language, request.mode, selection]);
    if (outstanding.current?.key !== key) outstanding.current = { key, request };
    open.mutate(outstanding.current.request, { onSuccess: data => {
      outstanding.current = null;
      if (onOpen) onOpen(data.id);
      else go(data.id);
    } });
  };
  return {
    current: active, go, report, start, open,
    startRecommended: (plan: RecommendedPractice, practiceDay?: string) => {
      if ((!onOpen && !currentScope()) || plan.status !== 'ready' || !plan.token) return;
      start({ requestId: generateId('next'), mode: 'practice', practiceToken: plan.token,
        ...(practiceDay ? { practiceDay } : {}), origins: plan.items.map(item => item.originId) });
    },
    check: (repeatPaperId?: string) => start({ requestId: generateId('check'), mode: 'check',
      ...(repeatPaperId ? { repeatPaperId } : {}) }),
  };
}
