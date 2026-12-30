import { useTutorQuestionBoundary } from '../../hooks/useQuestionTutorContext.js';
import type { RefObject } from 'react';
import { ReadingRecap } from './ReadingRecap.js';
import { domAnimation, LazyMotion, m as motion } from 'framer-motion';
import { CheckCircle2, XCircle, Bot, ChevronLeft, ChevronRight, Lightbulb } from 'lucide-react';
import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';
import { Progress } from '../ui/progress.js';
import { sound } from '../../utils/audio.js';
import type { AiTutorContext } from '../AiTutorDrawer.js';
import type { ReadingPassageSet } from '@lexdistill/protocol';
import type { useReadingRound } from './useReadingRound.js';

interface QuestionPanelProps {
  session: ReturnType<typeof useReadingRound> & {
    userId: string;
    activeSet: ReadingPassageSet | undefined;
    plainBody: string;
  };
  questionRef: RefObject<HTMLDivElement | null>;
  onOpenTutor?: ((ctx: AiTutorContext) => void) | undefined;
}

/** 右侧题目自测区（纯展示）：进度、选项、解析、导航与导师追问。 */
export function ReadingQuestionPanel({ session, questionRef, onOpenTutor }: QuestionPanelProps) {
  const { activeSet, question, totalQuestions, progressPct, stepIndex, selected, submitted, score, plainBody } = session;
  useTutorQuestionBoundary(activeSet && question ? JSON.stringify([activeSet.id, stepIndex]) : undefined);
  if (!activeSet || !question) {
    return (
      <div className="h-full rounded-2xl border border-dashed border-line-amber-900o20-amber-500o20 bg-paper-soft flex flex-col items-center justify-center gap-2 p-8 text-center">
        <p className="text-sm text-ink-stone-500">暂无配题 · 生成篇目后将在此作答</p>
      </div>
    );
  }
  return (
    <div ref={questionRef} className="h-full rounded-2xl border border-line-hairline bg-surface flex flex-col overflow-hidden">
      <div className="px-4 py-3 border-b border-line-hairline space-y-2">
        <div className="flex items-center justify-between text-xs text-ink-stone-500">
          <span className="font-mono">
            第 {stepIndex + 1} / {totalQuestions} 题
          </span>
          <span className="text-accent-ink-warm font-medium">
            本篇已答对 {score} 题
          </span>
        </div>
        <Progress value={progressPct} />
      </div>

      <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
        {activeSet.lastAttempt && <ReadingRecap key={[session.userId, activeSet.id, activeSet.review?.round].join(':')}
          set={activeSet} userId={session.userId} />}
        {question ? (
          <>
            <p className="text-sm font-semibold text-ink leading-relaxed">
              {question.prompt}
            </p>
            <div className="space-y-2" role="group" aria-label="选择答案">
              {question.options.map((opt) => {
                const isSel = selected === opt.key;
                const showOk = submitted && opt.key === question.correctAnswer;
                const showBad = submitted && isSel && opt.key !== question.correctAnswer;
                return (
                  <Button
                    key={opt.key}
                    type="button"
                    variant="outline"
                    disabled={submitted}
                    aria-pressed={isSel}
                    onClick={() => {
                      sound.playClick();
                      session.setSelected(opt.key);
                    }}
                    className={`h-auto w-full min-w-0 justify-start whitespace-normal px-3 py-3 text-left font-normal leading-6 transition-colors disabled:opacity-100 ${ showOk ? 'border-tone-emerald-500 bg-wash-emerald-500o10 text-ink-emerald-950 dark:text-tint-emerald-100' : showBad ? 'border-tone-rose-500 bg-wash-rose-500o10 text-ink-rose-950 dark:text-tint-rose-100' : isSel ? 'border-action bg-selection font-medium text-selection-ink' : '' }`}
                  >
                    <Badge variant="secondary" className="mr-2 font-mono shrink-0">
                      {opt.key}
                    </Badge>
                    <span className="min-w-0 break-words text-sm leading-6">{opt.text}</span>
                    {showOk && (
                      <CheckCircle2 className="w-4 h-4 ml-auto text-tone-emerald-600 shrink-0" />
                    )}
                    {showBad && <XCircle className="w-4 h-4 ml-auto text-ink-rose-600 shrink-0" />}
                  </Button>
                );
              })}
            </div>

            {submitted && (
              <LazyMotion features={domAnimation}>
                <motion.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="p-3 rounded-xl text-xs leading-relaxed bg-wash-amber-500o10 border border-tone-amber-500o20 text-ink-mute"
                >
                  <p className="flex items-start gap-1.5">
                    <Lightbulb className="w-3.5 h-3.5 shrink-0 mt-px" />
                    <span><strong>{selected === question.correctAnswer ? '回答正确' : '正确选项为 ' + question.correctAnswer}</strong>
                      {question.explanation && <span className="mt-1 block">{question.explanation}</span>}
                    </span>
                  </p>
                </motion.div>
              </LazyMotion>
            )}
          </>
        ) : (
          <div className="py-8 text-center text-sm text-ink-stone-400">
            暂无配套阅读理解题目
          </div>
        )}
      </div>

      <div className="p-3 border-t border-line-hairline flex flex-wrap items-center gap-2 justify-between">
        <Button
          variant="ghost"
          size="sm"
          disabled={stepIndex === 0 || session.awaiting}
          onClick={session.handlePrevQuestion}
        >
          <ChevronLeft className="w-4 h-4" /> 上一题
        </Button>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenTutor && submitted && question && (
            <Button
              variant="amber"
              size="sm"
              onClick={() =>
                onOpenTutor({
                  id: JSON.stringify([activeSet.id, stepIndex]), questionType: 'READING',
                  options: question.options, passage: plainBody,
                  questionText: `【阅读理解】篇目《${activeSet.title}》：${question.prompt}`,
                  userAnswer: question.options.find(o => o.key === selected)?.text,
                  correctAnswer: question.options.find(o => o.key === question.correctAnswer)?.text ?? question.correctAnswer,
                  skillTag: '长文阅读理解',
                  prompt: activeSet.origin === 'news' ? '讲解后请扮演同事，让我用目标语复述这条消息。' : undefined,
                  explanation: [activeSet.sourceLabel, activeSet.sourceUrl, question.explanation].filter(Boolean).join('\n'),
                })
              }
            >
              <Bot className="w-3.5 h-3.5" /> 追问导师
            </Button>
          )}

          {!submitted ? (
            <Button size="sm" disabled={!selected} onClick={session.handleSubmitAnswer}>
              提交本题
            </Button>
          ) : (
            <Button size="sm" disabled={session.completionPending || session.savingOtherPassage} onClick={session.handleNextQuestion}>
              {session.savingOtherPassage ? '正在保存其他篇目…' : session.completionPending ? '保存成绩中…' : stepIndex < totalQuestions - 1 ? '下一题' : session.awaiting ? '核对并完成本篇' : '完成本篇'}
              <ChevronRight className="w-4 h-4" />
            </Button>
          )}
        </div>
      </div>
      {session.writeError && <p role="alert" className="px-4 pb-3 text-sm">无法保存本机草稿，请留在此页完成本篇。</p>}
      {session.completionError && <p role="alert" className="px-4 pb-3 text-sm text-ink-rose-600">
        成绩未确认。答案已保留，重试会核对同一轮作答。{session.completionError !== '成绩未确认' && session.completionError}
      </p>}
    </div>
  );
}
