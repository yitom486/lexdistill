import { useIsMutating } from '@tanstack/react-query';
import { useMemo } from 'react';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from 'zod';
import { AssessmentSyllabusSchema, SyllabusRowSchema, type AssessmentSyllabus } from '@lexdistill/protocol';
import { generateId } from '@lexdistill/shared';
import { useSyllabus } from '../../queries/assessment-syllabus.js';
import { assessmentKey, type AssessmentScope } from '../../queries/assessment.js';
import { useAssessmentNavigation } from './useAssessmentNavigation.js';

type Row = AssessmentSyllabus['rows'][number];
const draftShape = z.object({
  title: z.string(), source: z.string(), version: z.string(), language: z.enum(['en','ja','ko']),
  materials: z.enum(['unopened','any']),
  rows: z.array(SyllabusRowSchema.extend({
    skillId: z.string(), level: z.string().nullable(), count: z.number(), points: z.number(),
  })).min(1).max(20),
}).strict();

function syllabusStore({ userId, language }: AssessmentScope) {
  const first: Row = {
    skillId: (language === 'ja' ? 'jp' : language) + '.reading.detail',
    level: null, type: 'choice', count: 1, points: 1,
  };
  return createStore<AssessmentSyllabus>()(persist<AssessmentSyllabus>(
    () => ({ language, title: '阅读细节练习', source: '自定大纲', version: '1', materials: 'unopened', rows: [first] }),
    {
      name: 'lexdistill-syllabus:' + JSON.stringify([userId, language]),
      merge: (saved, base) => {
        const value = draftShape.safeParse(saved);
        return value.success && value.data.language === language ? value.data : base;
      },
    },
  ));
}

export function useSyllabusForm(scope: AssessmentScope, onOpen?: (id: string) => void) {
  const store = useMemo(() => syllabusStore(scope), [scope.userId, scope.language]);
  const draft = useStore(store);
  const { coverage, review, pending } = useSyllabus(scope, !onOpen);
  const nav = useAssessmentNavigation(scope, onOpen && (id => {
    coverage.reset();
    onOpen(id);
  }));
  const parsed = AssessmentSyllabusSchema.safeParse(draft);
  const generating = useIsMutating({ mutationKey: [...assessmentKey(scope), 'generate'] }) > 0;
  const busy = generating || coverage.isPending || review.isPending || nav.open.isPending;
  const edit = (patch: Partial<AssessmentSyllabus>) => {
    if (busy) return;
    coverage.reset();
    nav.open.reset();
    store.setState(patch);
  };
  const row = (i: number, patch: Partial<Row>) =>
    edit({ rows: draft.rows.map((r, j) => i === j ? { ...r, ...patch } : r) });
  const add = () => edit({ rows: [...draft.rows, { ...draft.rows[0]!, skillId: '', count: 1 }] });
  const remove = (index: number) => edit({ rows: draft.rows.filter((_, i) => index !== i) });
  const check = () => { if (parsed.success) coverage.mutate(parsed.data); };
  const open = () => {
    if (!coverage.isSuccess || coverage.data.missing || !parsed.success) return;
    nav.start({ requestId: generateId('exam'), mode: 'exam', syllabus: coverage.variables, coverageToken: coverage.data.token });
  };
  const decide = (versionId: string, action: 'approve' | 'reject') => {
    review.mutate({ versionId, requestId: generateId('review'), action }, { onSuccess: check });
  };
  return { draft, valid: parsed.success, coverage, review, pending, nav, busy, edit, row, add, remove, check, open, decide };
}
