import { exerciseNames } from './exercise-names.js';
import { PrintedAnswerReview } from './PrintedAnswerReview.js';
import type { StudyActions } from './study-view.js';
import { useRef, useState } from 'react';
import type { ExerciseSnapshot, ExerciseAnswer, SubmitTextbookExercise, TextbookExerciseAttempt } from '@lexdistill/protocol';
import type { TextbookLearningContent } from '@lexdistill/document-model';
import { translateToBusinessError } from '@lexdistill/shared';
import { Check, RotateCcw } from 'lucide-react';
import { Button } from '../../ui/button.js';
import { Badge } from '../../ui/badge.js';
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group.js';
import { Textarea } from '../../ui/textarea.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select.js';
import { useTextbookExerciseMutation } from '../../../queries/textbook-practice.js';
import { usePreferencesStore } from '../../../stores/usePreferencesStore.js';
import { ExerciseGradingFeedback } from './ExerciseGradingFeedback.js';

type Exercise = TextbookLearningContent['exercises'][number];
export function PreviewExercise({ exercise, index, scope, temporary = true, offlineOwner, ask }: Pick<StudyActions, 'ask'> & { exercise: Exercise; index: number; scope?: Omit<ExerciseSnapshot, 'exercise'> | undefined; temporary?: boolean; offlineOwner?: string | undefined }) {
  const [answers, setAnswers] = useState<string[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [pairs, setPairs] = useState<Record<number, string>>({});
  const [submitted, setSubmitted] = useState(false);
  const [previous, setPrevious] = useState<TextbookExerciseAttempt>();
  const lastRequest = useRef<SubmitTextbookExercise | undefined>(undefined);
  const startedAt = useRef<number | undefined>(undefined);
  const preferences = usePreferencesStore();
  const subjective = ['TRANSLATION', 'SHORT_ANSWER', 'WRITING'].includes(exercise.type);
  const mutation = useTextbookExerciseMutation(scope?.documentId ?? '', scope?.chapterId ?? '',
    !temporary && !subjective && scope ? { exercise, language: scope.language } : undefined, offlineOwner);
  const strings = Array.isArray(exercise.answer)
    ? exercise.answer.filter((answer): answer is string => typeof answer === 'string') : exercise.answer ? [exercise.answer] : [];
  const slotLabel = (i:number) => exercise.printedKey ? '原题 '+exercise.printedKey.slots[i]?.number : '第 '+(i+1)+' 空';
  const reference = exercise.printedKey
    ? exercise.printedKey.slots.map(slot => slot.answers.join(' / ')).join('；') + '（PDF 第 ' + exercise.printedKey.page + (exercise.printedKey.endPage ? '–'+exercise.printedKey.endPage : '') + ' 页）'
    : typeof exercise.answer === 'string' ? exercise.answer
    : exercise.answer?.map(answer => typeof answer === 'string' ? answer : `${answer.left} → ${answer.right}`)
      .join(exercise.type === 'ORDERING' ? ' ' : '；');
  const choices = selected.map(position => exercise.options?.[position] ?? '');
  const correct = exercise.printedKey ? exercise.printedKey.slots.every((slot,i) => slot.answers.includes(answers[i]?.trim() ?? ''))
    : exercise.type === 'MATCHING'
    ? Array.isArray(exercise.answer) && exercise.answer.every(answer => typeof answer !== 'string'
      && pairs[exercise.left?.indexOf(answer.left) ?? -1] === answer.right)
    : exercise.type === 'ORDERING' ? choices.length === strings.length && choices.every((value, i) => value === strings[i])
    : exercise.type === 'MULTI_CHOICE' ? choices.length === strings.length && [...choices].sort().every((value, i) => value === [...strings].sort()[i])
    : exercise.type === 'CHOICE' ? choices[0] === exercise.answer
    : strings.every((answer, i) => answers[i]?.trim() === answer);
  const inputCount = exercise.type === 'FILL_BLANK' ? strings.length : 1;
  const hasInput = exercise.type === 'MATCHING' ? !!exercise.left?.length && exercise.left.every((_, i) => !!pairs[i])
    : exercise.type === 'ORDERING' ? selected.length === exercise.options?.length
    : exercise.type === 'CHOICE' || exercise.type === 'MULTI_CHOICE' ? !!selected.length
    : Array.from({ length: inputCount }, (_, i) => answers[i]?.trim()).every(Boolean);
  const reset = () => { setAnswers([]); setSelected([]); setPairs({}); setSubmitted(false); mutation.reset(); startedAt.current = undefined; };
  const answer: ExerciseAnswer = exercise.type === 'MATCHING' ? (exercise.left ?? []).map((left, i) => ({ left, right: pairs[i] ?? '' }))
      : exercise.type === 'CHOICE' || exercise.type === 'MULTI_CHOICE' || exercise.type === 'ORDERING' ? choices
      : exercise.type === 'FILL_BLANK' ? answers : answers[0] ?? '';
  const submit = (retry = false) => {
    if (!scope || mutation.isPending) return;
    const input: SubmitTextbookExercise = {
      requestId: crypto.randomUUID(), answer,
      ...(temporary ? { preview: { ...scope, exercise } } : { documentId: scope.documentId, chapterId: scope.chapterId, exerciseId: exercise.id,
        ...(retry && previous ? { retryAttemptId: previous.id } : previous ? { previousAttemptId: previous.id } : {}) }),
      ...(preferences.coachModelId ? { model: preferences.coachModelId } : {}), ...(preferences.coachEffort ? { effort: preferences.coachEffort } : {}),
      ...(startedAt.current !== undefined ? { timeSpentMs: Date.now() - startedAt.current } : {}),
    };
    lastRequest.current = input;
    setSubmitted(true);
    mutation.mutate(input, { onSuccess: result => setPrevious(result) });
  };
  const help = exercise.type === 'MULTI_CHOICE' ? '可以选择多个选项，选完后检查答案。'
    : exercise.type === 'ORDERING' ? '依次选择词块；点击已排列的词块可以撤回。'
    : exercise.type === 'MATCHING' ? '为左侧各项选择对应项。'
    : exercise.type === 'FILL_BLANK' ? `按题干空格的顺序填写${inputCount > 1 ? ` ${inputCount} 个答案` : '答案'}。`
    : subjective && offlineOwner ? '可对照参考答案，离线不进行 AI 批改。'
    : subjective ? '写出你的表达，不要求与参考答案逐字一致。可主动请求 AI 批改，或只对照参考。'
    : '选择一个答案。';

  if (!temporary && exercise.printedKey === null) {
    return <article className="space-y-4 rounded-2xl border border-line-soft bg-paper-soft p-6" aria-label={`练习 ${index+1}：填空`}>
      <Badge variant="outline">原书填空 · 待核对</Badge>
      <h3 className="whitespace-pre-wrap font-medium leading-7">{exercise.prompt}</h3>
      {offlineOwner ? <p>请在完整模式核对原书答案。</p> : scope && <PrintedAnswerReview exerciseRef={{documentId:scope.documentId, chapterId:scope.chapterId, exerciseId:exercise.id}} />}
    </article>;
  }
  return <article className="rounded-2xl border border-line-soft bg-paper-soft p-6" aria-label={`练习 ${index + 1}：${exerciseNames[exercise.type]}`} onFocusCapture={() => { if (startedAt.current === undefined && !submitted) startedAt.current = Date.now(); }}>
    <div className="mb-4 flex items-center gap-2">
      <span className="text-sm font-semibold text-accent-ink">{String(index + 1).padStart(2, '0')}</span>
      <Badge variant="outline">{exerciseNames[exercise.type]}</Badge>
      <span className="text-xs text-ink-muted" title={exercise.difficultyReason ?? undefined}>{exercise.difficultyTier === null ? '难度未估计' : `难度 ${exercise.difficultyTier}/5`}</span>
      {exercise.source === 'AI' && <span className="ml-auto text-xs text-ink-muted">AI 补充练习</span>}
    </div>
    <h3 className="whitespace-pre-wrap text-base font-medium leading-7">{exercise.prompt}</h3>
    <p className="mt-2 text-xs leading-6 text-ink-muted">{help}</p>
    {(exercise.type === 'CHOICE' || exercise.type === 'MULTI_CHOICE') && <ToggleGroup
      aria-label={exercise.prompt} orientation="vertical" multiple={exercise.type === 'MULTI_CHOICE'}
      value={selected.map(String)} disabled={submitted}
      onValueChange={(values: unknown[]) => setSelected(values.filter((value): value is string => typeof value === 'string').map(Number))}
      className="mt-5 flex-col">
      {exercise.options?.map((option, i) => <ToggleGroupItem key={i} value={String(i)} className="justify-start text-left">
        <span className="text-ink-muted">{String.fromCharCode(65 + i)}</span>{option}
      </ToggleGroupItem>)}
    </ToggleGroup>}
    {exercise.type === 'ORDERING' && <div className="mt-5 space-y-3">
      <div className="flex min-h-14 flex-wrap items-center gap-2 rounded-xl border border-dashed border-line-accent p-3" aria-label="已排列的词块">
        {selected.length ? selected.map((position, i) => <Button key={position} variant="amber" disabled={submitted}
          onClick={() => setSelected(previous => previous.filter((_, at) => at !== i))}>{exercise.options?.[position]}</Button>)
          : <span className="text-sm text-ink-muted">依次点击下面的词块</span>}
      </div>
      <div className="flex flex-wrap gap-2" aria-label="待选词块">
        {exercise.options?.map((option, position) => <Button key={position} variant="outline"
          disabled={submitted || selected.includes(position)} onClick={() => setSelected(previous => [...previous, position])}>{option}</Button>)}
      </div>
    </div>}
    {exercise.type === 'MATCHING' && <div className="mt-5 space-y-3">
      {exercise.left?.map((left, i) => <div key={i} className="grid grid-cols-2 items-center gap-4">
        <span className="rounded-xl border border-line-soft px-4 py-3 text-sm">{left}</span>
        <Select value={pairs[i] ?? null} disabled={submitted} onValueChange={value => setPairs(previous => ({ ...previous, [i]: value ?? '' }))}>
          <SelectTrigger aria-label={`匹配：${left}`} className="h-12"><SelectValue placeholder="选择对应项" /></SelectTrigger>
          <SelectContent>{exercise.right?.map((right, position) => <SelectItem key={position} value={right}>{right}</SelectItem>)}</SelectContent>
        </Select>
      </div>)}
    </div>}
    {(exercise.type === 'FILL_BLANK' || subjective) && <div className="mt-5 space-y-3">
      {Array.from({ length: inputCount }, (_, i) => <label key={i} className="block space-y-2">
        <span className="text-xs text-ink-muted">{exercise.type === 'FILL_BLANK' ? slotLabel(i) : '你的作答'}</span>
        <Textarea aria-label={inputCount === 1 ? `${exercise.prompt} 作答` : `${exercise.prompt} ${slotLabel(i)}`}
          value={answers[i] ?? ''} onChange={event => setAnswers(previous => { const next = [...previous]; next[i] = event.target.value; return next; })}
          disabled={submitted} rows={exercise.type === 'FILL_BLANK' ? 1 : exercise.type === 'TRANSLATION' ? 3 : 5}
          placeholder={exercise.type === 'FILL_BLANK' ? '填写这一空…' : '写下你的表达…'} />
      </label>)}
    </div>}
    <div className="mt-5 flex items-center gap-3">
      <Button disabled={!hasInput || submitted || mutation.isPending} onClick={() => { if (!subjective && !temporary) submit(); else setSubmitted(true); }}><Check className="h-4 w-4" />{subjective ? '对照参考答案' : '检查答案'}</Button>
      {subjective && !offlineOwner && scope && <Button variant="amber" disabled={!hasInput || mutation.isPending || !preferences.coachModelId || !!mutation.data || mutation.isError} onClick={() => submit()}>{mutation.isPending ? 'AI 批改中…' : '请求 AI 批改'}</Button>}
      {submitted && <Button variant="ghost" disabled={mutation.isPending} onClick={reset}><RotateCcw className="h-4 w-4" />{previous && !temporary ? '修改后再答' : '重新作答'}</Button>}
      {previous && !temporary && <Button variant="ghost" disabled={mutation.isPending} onClick={() => { reset(); setPrevious(undefined); }}>开始新一轮练习</Button>}
    </div>
    {mutation.isPending && <p role="status" className="mt-3 text-sm text-ink-muted">正在批改这次提交；答案已冻结，批改完成后可以修改。</p>}
    {!mutation.isPending && mutation.data && <ExerciseGradingFeedback result={mutation.data} onRetry={() => submit(true)} />}
    {mutation.isError && <div role="alert" className="mt-3 space-y-2 text-sm text-ink-muted"><p>{translateToBusinessError(mutation.error, 'submitTextbookExercise').userMessage}</p><Button variant="outline" onClick={() => { if (lastRequest.current) mutation.mutate(lastRequest.current, { onSuccess: result => setPrevious(result) }); }}>重试请求</Button></div>}
    {submitted && (temporary || subjective || mutation.data?.grading) && <div role="status" className="mt-5 rounded-xl border border-line-soft bg-surface-warm p-4">
      <p className="font-medium">{subjective ? mutation.data?.grading ? '参考对照' : '参考对照 · 尚未评分' : !temporary ? '参考对照' : correct ? '回答正确' : '再核对一下'}</p>
      {ask && <Button size="sm" variant="outline" onClick={() => ask(exercise.prompt, [
        '题目 ' + exercise.prompt,
        '我的作答 ' + (typeof answer === 'string' ? answer : answer.map(item =>
          typeof item === 'string' ? item : item.left + ' → ' + item.right).join('、')),
        reference && '参考答案 ' + reference,
        exercise.explanation,
        mutation.data?.grading?.feedback,
      ].filter(Boolean).join('\n'))}>追问本题</Button>}
      {reference && <p className="mt-2 text-sm leading-7">参考答案：{reference}</p>}
      {exercise.explanation && <p className="mt-2 text-sm leading-7 text-ink-muted">{exercise.explanation}</p>}
      {subjective && exercise.gradingNotes && <p className="mt-2 text-sm leading-7 text-ink-muted">评分要点：{exercise.gradingNotes}</p>}
    </div>}
  </article>;
}
