import { useMemo, useRef, useState } from 'react';
import { createStore, useStore } from 'zustand';
import { persist } from 'zustand/middleware';
import { toast } from 'sonner';
import type { ReadingPassageSet } from '@lexdistill/protocol';
import { sound } from '../../utils/audio.js';
import { useSubmitReadingPracticeMutation } from '../../queries/reading-news-queries.js';
import { fireSuccessConfetti } from '../magicui/index.js';

type Round = {
  round: number;
  stepIndex: number;
  selected: string | null;
  submitted: boolean;
  answers: string[];
  awaiting: boolean;
};

function initial(round: number): Round {
  return { round, stepIndex: 0, selected: null, submitted: false, answers: [], awaiting: false };
}

function restore(value: unknown, set: ReadingPassageSet, empty: Round) {
  const saved = value as Round;
  const questions = set.questions;
  const valid = (choice: string, i: number) => questions[i]?.options.some(option => option.key === choice);
  if (saved?.round !== empty.round || !Number.isInteger(saved.stepIndex) || !questions[saved.stepIndex] ||
      !Array.isArray(saved.answers) || saved.answers.length < saved.stepIndex || !saved.answers.every(valid) ||
      (saved.selected !== null && !valid(saved.selected, saved.stepIndex)) ||
      typeof saved.submitted !== 'boolean' || typeof saved.awaiting !== 'boolean' ||
      (saved.submitted && saved.answers[saved.stepIndex] !== saved.selected) ||
      (saved.awaiting && (!saved.submitted || saved.stepIndex !== questions.length - 1 || saved.answers.length !== questions.length))) {
    return empty;
  }
  return saved;
}

export function useReadingRound(set: ReadingPassageSet | undefined, userId: string, scope: string) {
  const submit = useSubmitReadingPracticeMutation(userId);
  // 同篇重新拉取时仍以本轮开始时的轮次提交，不能因后台刷新追加一轮。
  const store = useMemo(() => createStore<Round>()(persist(
    () => initial((set?.lastAttempt?.round ?? 0) + 1), {
      name: 'lexdistill-reading:' + scope,
      merge: (saved, empty) => set && saved ? restore(saved, set, empty) : empty,
    },
  )), [scope]);
  const current = useRef(store);
  current.current = store;
  const state = useStore(store);
  const [writeError, setWriteError] = useState(false);
  const save = (change: Partial<Round>) => {
    try {
      store.setState(change);
      setWriteError(!store.persist);
    } catch {
      setWriteError(true);
    }
  };
  const { stepIndex, selected, submitted, answers, awaiting, round } = state;
  const question = set?.questions[stepIndex];
  const totalQuestions = set?.questions.length ?? 0;
  const score = set?.questions.filter((q, index) => answers[index] === q.correctAnswer).length ?? 0;
  const progressPct = totalQuestions ? ((stepIndex + Number(submitted)) / totalQuestions) * 100 : 0;
  const same = submit.variables?.setId === set?.id && submit.variables?.round === round;
  const completionPending = same && submit.isPending;
  const completionError = awaiting && !completionPending ? (same && submit.error?.message) || '成绩未确认' : null;
  const sending = useRef(false);

  const handleSubmitAnswer = () => {
    if (!selected || !question || store.getState().submitted || awaiting) return;
    const next = answers.slice();
    next[stepIndex] = selected;
    save({ submitted: true, answers: next });
    if (selected === question.correctAnswer) {
      sound.playCorrect();
      toast.success('回答正确！');
    } else {
      sound.playMistake();
      toast.error('回答有误，正确答案为 ' + question.correctAnswer);
    }
  };
  const move = (to: number) => {
    if (awaiting || to < 0 || to >= totalQuestions) return;
    sound.playClick();
    save({ stepIndex: to, selected: answers[to] ?? null, submitted: false });
  };
  const handleNextQuestion = () => {
    if (!set || !submitted || sending.current || store.getState() !== state) return;
    if (stepIndex < totalQuestions - 1) return move(stepIndex + 1);
    if (answers.length !== totalQuestions) return;
    sending.current = true;
    save({ awaiting: true });
    submit.mutate({ setId: set.id, round, answers }, {
      onSuccess(receipt) {
        if (current.current !== store) return;
        if (receipt.score >= Math.ceil(totalQuestions * 0.8)) {
          fireSuccessConfetti();
          sound.playSuccess();
        }
        toast.success(`本篇成绩已保存：${receipt.score}/${totalQuestions} 题正确。`);
        save(initial(receipt.round + 1));
        try { store.persist?.clearStorage(); } catch { setWriteError(true); }
      },
      onSettled() { sending.current = false; },
    });
  };

  return {
    stepIndex, selected, submitted, score, question, progressPct, totalQuestions, writeError,
    completionPending, completionError, awaiting, handleSubmitAnswer, handleNextQuestion,
    savingOtherPassage: submit.isPending && !same,
    handlePrevQuestion: () => move(stepIndex - 1),
    setSelected: (key: string) => { if (!submitted && !awaiting) save({ selected: key }); },
  };
}
