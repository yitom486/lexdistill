import { useRef, useState, type ReactNode } from 'react';
import { Loader2, PenLine, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/button.js';
import { Tabs, TabsList, TabsTrigger, TabsIndicator } from './ui/tabs.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import { useGenerateWritingPromptsMutation } from '../queries/reading-news-queries.js';
import { writingScope } from '../stores/writing-session.js';
import { useSubjectiveGrading } from './subjective/useSubjectiveGrading.js';
import { SubjectivePromptCard } from './subjective/SubjectivePromptCard.js';
import { SubjectiveFeedbackCard } from './subjective/SubjectiveFeedbackCard.js';

interface WritingOptions {
  genre?: string;
  difficulty?: number;
  controls?: (busy: boolean) => ReactNode;
}

export function SubjectiveWritingWorkbench(options: WritingOptions) {
  const userId = useUserProfileStore(s => s.profile.userId);
  const shell = useLearningShell();
  const scope = writingScope(userId, shell.track, options.controls ? 'studio' : 'quiz');
  return <WritingSession key={scope} scope={scope} {...options} userId={userId} language={shell.trackName} />;
}

function WritingSession({ userId, language, scope, genre = 'translation', difficulty = 3, controls }:
  WritingOptions & { scope: string; userId: string; language: string }) {
  const grading = useSubjectiveGrading(scope);
  const { items, index, save } = grading;
  const exercise = items[index]?.prompt;
  const [confirm, setConfirm] = useState(false);
  const generation = useGenerateWritingPromptsMutation(userId);
  const generating = useRef(false);
  if (!grading.writable) return <p role="alert">无法读取本地草稿。请检查桌面存储后重新打开，原有内容已保留。</p>;
  const generate = () => {
    if (generating.current || generation.isPending || grading.isGrading) return;
    if (!confirm && items.some(item => item.text.length > 0)) {
      setConfirm(true);
      return;
    }
    setConfirm(false);
    generating.current = true;
    generation.mutate({ genre, difficulty, count: 3, collect: true }, {
      onSuccess({ prompts, collected }) {
        save({ items: prompts.map(prompt => ({ prompt, text: '' })), index: 0 });
        toast.success(collected ? '题干已生成并写入练习队列' : '本次生成 ' + prompts.length + ' 道写作题干');
      },
      onError(error) { toast.error(error.message); },
      onSettled() { generating.current = false; },
    });
  };
  return (
    <div className="w-full space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        {controls?.(generation.isPending)}
        {!confirm && <Button onClick={generate} disabled={generation.isPending || grading.isGrading}>
          {generation.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
          {generation.isPending ? '正在生成…' : controls ? '生成题干' : '生成新题干'}
        </Button>}
      </div>
      {confirm && <section className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface p-4">
        <p className="mr-auto text-sm">生成成功后会替换当前题组、草稿和本页反馈。</p>
        <Button variant="outline" onClick={() => setConfirm(false)}>保留当前题组</Button>
        <Button disabled={grading.isGrading} onClick={generate}>确认替换</Button>
      </section>}
      {grading.storageError && <p role="alert">本地写入失败，当前内容只在此页面保留。离开前请复制答案。</p>}
      {generation.isError && <p role="alert" className="text-sm text-ink-rose-600">{generation.error.message}</p>}
      {exercise ? (
        <section className="space-y-5 rounded-2xl border border-line-hairline bg-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs value={String(index)} onValueChange={value => {
              if (value === null || Number(value) === index) return;
              save({ index: Number(value) });
            }}>
              <TabsList aria-label="写作题目">
                <TabsIndicator />
                {items.map((item, i) => <TabsTrigger value={String(i)} key={item.prompt.id}>题目 {i + 1}</TabsTrigger>)}
              </TabsList>
            </Tabs>
            <span className="text-sm text-ink-ghost">{exercise.category}</span>
          </div>
          <fieldset disabled={generation.isPending} className="min-w-0">
            <SubjectivePromptCard exercise={exercise} grading={grading} />
          </fieldset>
          {grading.gradingResult && <SubjectiveFeedbackCard key={exercise.id} grading={grading} />}
        </section>
      ) : (
        <section className="flex min-h-72 flex-col items-center justify-center gap-4 rounded-2xl border border-line-hairline bg-surface p-8 text-center">
          <PenLine className="size-12 rounded-xl bg-selection p-3 text-selection-ink" />
          <h2 className="text-xl font-semibold">{generation.isPending ? '正在准备题目…' : '暂无写作题干'}</h2>
          <p className="text-sm text-ink-mute">{controls && '选择体裁与难度，'}生成题目后用{language}作答。提交后由 AI 批改。</p>
        </section>
      )}
    </div>
  );
}
