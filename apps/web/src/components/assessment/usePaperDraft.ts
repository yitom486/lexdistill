import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { createJSONStorage, persist } from 'zustand/middleware';
import { AnswerAssessmentSchema, type AnswerAssessment, type AssessmentPaper } from '@lexdistill/protocol';
import { useSaveAssessment } from '../../queries/assessment.js';

interface LocalDraft { draft: AnswerAssessment | null }

function createAnswerStore(paper: AssessmentPaper) {
  return createStore<LocalDraft>()(persist<LocalDraft, [], [], AnswerAssessment | null>(
    () => ({ draft: null }),
    {
      name: 'lexdistill-assessment:' + JSON.stringify([paper.userId, paper.language, paper.id]),
      storage: createJSONStorage(() => window.localStorage),
      partialize: state => state.draft,
      merge(saved, current) {
        const candidate = AnswerAssessmentSchema.safeParse(saved);
        if (!candidate.success || candidate.data.answers.length !== paper.count) return current;
        const valid = candidate.data.answers.every((value, i) => {
          const options = paper.items[i]?.options;
          return !value || !options || (/^[A-H]$/.test(value) && value.charCodeAt(0) - 65 < options.length);
        });
        return valid ? { draft: candidate.data } : current;
      },
    },
  ));
}

function sameAnswers(a: AnswerAssessment, b: AnswerAssessment) {
  return a.assistance === b.assistance && a.answers.length === b.answers.length &&
    a.answers.every((value, i) => value === b.answers[i]);
}

export function usePaperDraft(paper: AssessmentPaper) {
  // Keep the local branch alive while a background read brings in a different revision.
  const store = useMemo(() => createAnswerStore(paper), [paper.id, paper.userId, paper.language]);
  const { draft } = useStore(store);
  const save = useSaveAssessment(paper, paper.id);
  const [writeFailed, setWriteFailed] = useState(false);
  const dirty = draft !== null && !sameAnswers(draft, paper);
  const conflict = dirty && (paper.status === 'submitted' || draft.revision !== paper.revision ||
    (paper.assistance === 'assisted' && draft.assistance !== 'assisted')) ? draft : null;
  const input: AnswerAssessment = dirty && !conflict ? draft
    : { answers: paper.answers, revision: paper.revision, assistance: paper.assistance };

  const clear = useCallback(() => {
    try {
      store.setState({ draft: null });
      store.persist?.clearStorage();
      setWriteFailed(false);
    } catch { setWriteFailed(true); }
  }, [store]);

  // A matching receipt also resolves the case where the original HTTP reply was lost.
  useEffect(() => {
    if (draft && !dirty && (paper.status === 'submitted' || draft.revision < paper.revision)) clear();
  }, [draft, dirty, paper.status, paper.revision, clear]);

  const write = (next: AnswerAssessment) => {
    try {
      store.setState({ draft: next });
      setWriteFailed(!store.persist);
    } catch { setWriteFailed(true); }
    save.reset();
  };
  const update = (patch: Partial<Pick<AnswerAssessment, 'assistance' | 'answers'>>) => {
    if (conflict || save.isPending || paper.status !== 'open') return;
    write({ ...input, ...patch });
  };
  const answer = (index: number, value: string) => {
    const answers = input.answers.slice();
    answers[index] = value;
    update({ answers });
  };
  const resolve = (local: boolean) => {
    if (!conflict || save.isPending) return;
    if (local) {
      if (paper.status !== 'open') return;
      write({ ...conflict, revision: paper.revision,
        assistance: paper.assistance === 'assisted' ? 'assisted' : conflict.assistance });
    } else {
      clear();
      save.reset();
    }
  };
  const submit = (action: 'draft' | 'submit') => {
    if (conflict || paper.status !== 'open' || save.isPending) return;
    save.mutate({ input, action });
  };
  return {
    input, answer, submit, update, save, writeFailed, conflict, resolve,
    complete: input.answers.every(a => a.trim().length > 0), dirty,
  };
}
