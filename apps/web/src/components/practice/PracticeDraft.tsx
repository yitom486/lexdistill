import { useRef, useState, type ReactNode } from 'react';
import type { PracticeItemAttempt, TargetLanguageCode } from '@lexdistill/protocol';
import { useSavePracticeDraftMutation, type PracticeRunnerItemDTO } from '../../queries/practice-plan.js';
import { Button } from '../ui/button.js';
import { Textarea } from '../ui/textarea.js';

export function canDraft(item: PracticeRunnerItemDTO, attempt?: PracticeItemAttempt) {
  return (!attempt || attempt.status === 'PENDING' || attempt.status === 'DRAFT')
    && item.gradingMode !== 'AUTO_IMMEDIATE'
    && (item.question.type === 'TRANSLATION' || item.question.type === 'LISTENING_DICTATION');
}

interface Edit {
  previous: PracticeItemAttempt | null;
  text: string;
}
interface Props {
  userId: string;
  language: TargetLanguageCode;
  runId: string;
  itemId: string;
  attempt: PracticeItemAttempt | undefined;
  disabled?: boolean;
  onChange?: (text: string, previous: PracticeItemAttempt | null) => void;
  onSaved?: (saved: PracticeItemAttempt) => void;
  children?: (text: string, change: (value: string) => void, save: () => void) => ReactNode;
}

export function PracticeDraft({ userId, language, runId, itemId, attempt, disabled, onChange, onSaved, children }: Props) {
  const mutation = useSavePracticeDraftMutation(userId, language);
  const [edit, setEdit] = useState<Edit | null>(null);
  const saving = useRef(false);
  const text = edit?.text ?? attempt?.userAnswer ?? '';
  const dirty = edit !== null && text !== (attempt?.userAnswer ?? '');
  const changedElsewhere = dirty && (edit.previous?.id !== attempt?.id ||
    edit.previous?.userAnswer !== attempt?.userAnswer);
  const change = (value: string) => {
    setEdit(current => ({ previous: current ? current.previous : attempt ?? null, text: value }));
    onChange?.(value, edit ? edit.previous : attempt ?? null);
  };
  const save = async () => {
    if (!edit || !dirty || saving.current || changedElsewhere || disabled) return;
    saving.current = true;
    try {
      const saved = await mutation.mutateAsync({ runId, itemId, previous: edit.previous, userAnswer: text });
      // Typing can continue while a save is in flight. Keep newer keystrokes.
      setEdit(current => current && current.text !== text ? { ...current, previous: saved } : null);
      onSaved?.(saved);
    } catch {
      // The mutation error is shown inline. Keep the unsaved text available for retry.
    } finally {
      saving.current = false;
    }
  };
  return (
    <div className="space-y-2">
      {children ? children(text, change, save) : (
        <Textarea aria-label="主观题草稿" placeholder="填写草稿" value={text} rows={4}
          onChange={event => change(event.target.value)} onBlur={save} />
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Button size="sm" variant="outline" disabled={disabled || !dirty || mutation.isPending || changedElsewhere}
          onMouseDown={e => e.preventDefault()} onClick={save}>
          {mutation.isPending ? '保存中…' : mutation.isError ? '重试保存' : '保存草稿'}
        </Button>
        {mutation.isError && <span role="alert">{mutation.error.message}</span>}
        {changedElsewhere ? <>
          <span role="alert">草稿已在别处更新，当前输入尚未保存。</span>
          <Button size="sm" variant="outline" onClick={() => {
            setEdit(null);
            mutation.reset();
            onChange?.(attempt?.userAnswer ?? '', attempt ?? null);
          }}>放弃本次修改，读取新草稿</Button>
        </> : <span role="status">{dirty ? '尚未保存' : attempt?.status === 'DRAFT' ? '草稿已保存' : ''}</span>}
      </div>
    </div>
  );
}
