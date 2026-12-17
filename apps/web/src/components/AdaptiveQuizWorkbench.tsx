import React, { useState } from 'react';
import { toast } from 'sonner';
import { Sparkles, Loader2, BookOpenCheck } from 'lucide-react';
import { inferLanguageFromSkillId } from '@lexdistill/shared';
import { GeneratedQuestionSchema } from '@lexdistill/protocol';
import { Button } from './ui/button.js';
import { Tabs, TabsList, TabsTrigger, TabsIndicator } from './ui/tabs.js';
import { SubjectiveWritingWorkbench } from './SubjectiveWritingWorkbench.js';
import { QuizRound } from './practice/QuizRound.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { PlanIntentBanner } from './PlanIntentBanner.js';
import type { AiTutorContext } from './AiTutorDrawer.js';
import { useQuestionsQuery } from '../queries/cards-mistakes-questions.js';
import { useGenerateAdaptiveQuizMutation } from '../queries/useAgentMutations.js';
import { writingScope } from '../stores/writing-session.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import { toQuizQuestionItem } from '../lib/quiz-question.js';

export function AdaptiveQuizWorkbench({ onOpenTutor }: { onOpenTutor: (context: AiTutorContext) => void }) {
  const shell = useLearningShell();
  const userId = useUserProfileStore(s => s.profile.userId);
  const query = useQuestionsQuery(userId, shell.track);
  const generate = useGenerateAdaptiveQuizMutation();
  const presented = useStudySessionStore(s => s.presentedQuiz);
  const planIntent = useStudySessionStore(s => s.planIntent);
  const [mode, setMode] = useState(() =>
    useStudySessionStore.getState().writingResume === writingScope(userId, shell.track, 'quiz')
      ? 'SUBJECTIVE' : 'OBJECTIVE');
  const [round, setRound] = useState(0);
  const objective = (presented?.questions ?? []).filter(q =>
    ['MULTIPLE_CHOICE', 'FILL_IN_BLANK', 'SENTENCE_REORDER'].includes(q.type) && inferLanguageFromSkillId(q.testedSkillId) === shell.track);
  const available = objective.length ? objective.map(toQuizQuestionItem) : query.data ?? [];
  const questions = planIntent?.skillId ? available.filter(q => q.testedSkill === planIntent.skillId) : available;

  const generateQuestions = async () => {
    try {
      const reply = await generate.mutateAsync({ count: 5, ...(planIntent?.skillId ? { weaknessSkillId: planIntent.skillId } : {}) });
      const parsed = GeneratedQuestionSchema.array().parse((reply as { questions?: unknown }).questions);
      if (!parsed.length) throw new Error('当前考点暂无可用题目，请先完成对应讲义或调整考点。');
      useStudySessionStore.getState().presentQuiz({ surface: 'quiz', questions: parsed, stepIndex: 0 });
      setRound(value => value + 1);
      toast.success('已准备 ' + parsed.length + ' 道练习题');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '准备题目失败，请重试。');
    }
  };

  const prepare = (
    <Button onClick={() => void generateQuestions()} disabled={generate.isPending} className="rounded-lg px-5">
      {generate.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
      {generate.isPending ? '正在准备题目…' : planIntent?.skillId ? `练习${planIntent.skillName ?? '当前考点'}` : '针对弱项练习'}
    </Button>
  );
  return (
    <div className="flex w-full flex-col gap-5">
      <h1 className="text-2xl font-bold tracking-tight text-ink">自适应做题</h1>
      <PlanIntentBanner />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={mode} onValueChange={value => value && setMode(value)}>
          <TabsList><TabsIndicator /><TabsTrigger value="OBJECTIVE">语法与词汇练习</TabsTrigger><TabsTrigger value="SUBJECTIVE">写作与翻译</TabsTrigger></TabsList>
        </Tabs>
        {mode === 'OBJECTIVE' && questions.length > 0 && prepare}
      </div>
      {mode === 'SUBJECTIVE' ? <SubjectiveWritingWorkbench /> : questions.length ? (
        <QuizRound key={`${shell.track}:${round}:${questions.map(question => question.id).join(',')}`} questions={questions} language={shell.track} onOpenTutor={onOpenTutor} />
      ) : (
        <section className="flex min-h-72 flex-col items-center justify-center gap-4 rounded-2xl border border-line-hairline bg-surface px-6 py-12 text-center">
          {query.isLoading ? <p role="status">正在读取题库…</p> : query.isError ? (
            <>
              <p role="alert">题库读取失败，请重试。</p>
              <Button variant="outline" onClick={() => void query.refetch()}>重试</Button>
            </>
          ) : (
            <>
              <span className="grid size-14 place-items-center rounded-2xl bg-selection text-selection-ink">
                <BookOpenCheck className="size-7" />
              </span>
              <h2 className="text-xl font-semibold">{planIntent?.skillId ? '当前考点暂无题目' : shell.trackName + '题库暂无练习'}</h2>
              <p className="max-w-md text-sm leading-relaxed text-ink-mute">
                {planIntent?.skillId ? '可以针对当前考点准备一组练习，或返回今日学习。' : '准备一组语法与词汇题。提交作答后，可以查看解析，复习错题。'}
              </p>
              {prepare}
              {generate.isError && <p role="alert" className="text-sm text-ink-rose-700-rose-400">练习未能生成，请重试。</p>}
            </>
          )}
        </section>
      )}
    </div>
  );
}
