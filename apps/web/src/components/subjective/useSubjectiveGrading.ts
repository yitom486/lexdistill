import { useRef, useState } from 'react';
import { useStore } from 'zustand';
import { toast } from 'sonner';
import { sound } from '../../utils/audio.js';
import { fireSuccessConfetti } from '../magicui/index.js';
import { useGradeSubjectiveMutation } from '../../queries/useAgentMutations.js';
import { useLearningShell } from '../../hooks/useLearningShell.js';
import { createWritingSession, type WritingItem } from '../../stores/writing-session.js';

export function useSubjectiveGrading(scope: string) {
  const [store] = useState(() => createWritingSession(scope));
  const { items, index } = useStore(store);
  const item = items[index];
  const { track } = useLearningShell();
  const grade = useGradeSubjectiveMutation();
  const busy = useRef(false);
  const [storageError, setStorageError] = useState(false);
  const writable = store.persist?.hasHydrated();
  const save = (next: Partial<ReturnType<typeof store.getState>>) => {
    if (!writable) return;
    try {
      store.setState(next);
      setStorageError(false);
    } catch {
      // Zustand 更新内存后再写入存储，失败时依然保留当前输入。
      setStorageError(true);
    }
  };
  const updateItem = (updated: WritingItem) => {
    const current = store.getState().items;
    if (current[index]?.prompt !== updated.prompt) return;
    save({ items: current.map((entry, i) => i === index ? updated : entry) });
  };
  const setInputSubmission = (text: string) => {
    if (item) updateItem({ prompt: item.prompt, text });
  };
  const handleGradeSubmit = () => {
    if (!item?.text.trim() || item.result || busy.current || grade.isPending) return;
    const { prompt, text } = item;
    const requestId = item.requestId ?? crypto.randomUUID();
    busy.current = true;
    updateItem({ prompt, text, requestId });
    const active = () => store.getState().items[index]?.requestId === requestId;
    grade.mutate({
      requestId, language: track, questionId: prompt.id, prompt: prompt.chinesePrompt,
      standardAnswer: prompt.standardAnswer, userSubmission: text.trim(), testedSkillId: prompt.testedSkillId,
    }, {
      onSuccess(result) {
        if (!active()) return;
        updateItem({ prompt, text, requestId, result });
        if (store.getState().index !== index) return;
        if (result.isCorrect) {
          sound.playSuccess();
          fireSuccessConfetti();
        } else sound.playMistake();
      },
      onError(error) {
        if (active() && store.getState().index === index) toast.error(error.message);
      },
      onSettled() { busy.current = false; },
    });
  };

  const sameRequest = !!item?.requestId && item.requestId === grade.variables?.requestId;
  return {
    items, index, save, writable, storageError, setInputSubmission,
    inputSubmission: item?.text ?? '',
    gradingResult: item?.result,
    isGrading: grade.isPending,
    currentPending: sameRequest && grade.isPending,
    unconfirmed: !!item?.requestId && !item.result && !(sameRequest && grade.isPending),
    error: sameRequest ? grade.error?.message : undefined,
    resetAnswer: () => setInputSubmission(''),
    handleGradeSubmit,
  };
}

export type SubjectiveGrading = ReturnType<typeof useSubjectiveGrading>;
