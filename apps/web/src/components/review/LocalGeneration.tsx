import { useState } from 'react';
import { BankQuestionCard } from '../generation/BankQuestionCard.js';
import { useBankAudio } from '../generation/useBankAudio.js';
import { BankAudioButton } from '../generation/BankAudioButton.js';
import type { GenerationAudioSummary, GenerationTaskSummary, TargetLanguageCode } from '@lexdistill/protocol';
import {
  useBankSubmissionsQuery, useGenerationPaperQuery, useGenerationTaskQuery, useGenerationTasksQuery,
  type ReleasedQuestion,
} from '../../queries/generation.js';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';
import { PresetFields } from '../generation/PresetFields.js';
import { usePresetPlan } from '../generation/usePresetPlan.js';
import { Button } from '../ui/button.js';

type Scope = { userId: string; language: TargetLanguageCode };
type Saved = Scope & { taskId: string; paperId: string; audio: GenerationAudioSummary[] };

function status(task: Pick<GenerationTaskSummary, 'status' | 'isExpired'>) {
  if (task.status === 'COMPLETED') return '已完成';
  if (task.status === 'CANCELLED') return '已取消';
  return task.isExpired ? '已过期' : '未完成';
}

function Solution({ question }: { question: ReleasedQuestion }) {
  const masked = usePreferencesStore(s => s.maskTextEnabled);
  const { answer, material } = question;
  function solution() {
    switch (answer.type) {
      case 'MULTIPLE_CHOICE': return answer.correctKey;
      case 'FILL_BLANK': return answer.acceptedAnswers.join(' / ');
      case 'REORDER': return answer.correctOrder.map(i => answer.chunks[i]).join(' ');
      case 'SHORT_ANSWER':
      case 'TRANSLATION': return answer.referenceAnswer;
      case 'WRITING': return answer.sampleAnswer;
    }
  }
  return <div className="space-y-1 rounded-lg border border-line p-3">
    <p>参考答案 · {solution()}</p>
    <p>讲解 · {question.explanation}</p>
    {'rubric' in answer && <p>评分标准 · {answer.rubric}</p>}
    {!masked && material?.type === 'LISTENING' && <p>听力原文 · {material.turns.map(turn => turn.text).join(' ')}</p>}
  </div>;
}

function SavedPaper({ userId, language, taskId, paperId, audio }: Saved) {
  const player = useBankAudio({ userId, taskId, paperId, language, audio, reviewOnly: true });
  const [mode, setMode] = useState<'history' | 'review' | 'practice'>('history');
  const review = mode === 'review';
  const practice = mode === 'practice';
  const paper = useGenerationPaperQuery(userId, taskId, paperId, language, review);
  const submissions = useBankSubmissionsQuery(userId, taskId, paperId, language);
  const failed = paper.isError ? paper : submissions.isError ? submissions : undefined;
  if (failed) return <div role="alert">
    <p>{failed.error?.message}</p>
    <Button variant="outline" onClick={() => void failed.refetch()}>重新读取试卷</Button>
  </div>;
  if (!paper.data || !submissions.data) return <p role="status">正在读取试卷和作答…</p>;
  const records = submissions.data;
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      {!review &&
        <Button size="sm" onClick={() => { player.stop(); setMode(practice ? 'history' : 'practice'); }}>
          {practice ? '查看作答记录' : '开始作答'}
        </Button>}
      <Button size="sm" variant="outline" onClick={() => { player.stop(); setMode(review ? 'history' : 'review'); }}>
        {review ? '返回题目' : '查看复盘'}
      </Button>
    </div>
    {paper.data.items.map((entry, index) => {
      const item = 'question' in entry ? entry.question : entry;
      const answers = records.filter(row => row.questionId === item.id);
      if (practice && !('question' in entry)) {
        return <BankQuestionCard key={item.id} player={player} userId={userId} taskId={taskId} paperId={paperId}
          item={entry} index={index} reviewQuestion={null} submissions={answers} allowGrading={false} />;
      }
      return <article key={item.id} className="space-y-2 rounded-xl border border-line p-4">
        <h3 className="font-medium">{index + 1}. {item.prompt}</h3>
        {item.material?.type === 'READING' && <p>{item.material.text}</p>}
        {item.material?.type === 'LISTENING' && <>
          <p>听力 · {item.material.title}</p>
          {item.materialId && audio.some(a => a.materialId === item.materialId)
            ? <BankAudioButton player={player} materialId={item.materialId} turns={null} />
            : <p className="text-ink-muted">本卷未保存这段听力音频。</p>}
        </>}
        {item.answer.type === 'MULTIPLE_CHOICE' && item.answer.options.map(option => <p key={option.key}>{option.key}. {option.text}</p>)}
        {item.answer.type === 'REORDER' && <p>{item.answer.chunks.join(' / ')}</p>}
        {answers.length === 0 && <p className="text-ink-muted">本卷未作答</p>}
        {answers.map(row => <div key={row.submissionId}>
          <p>我的作答 · {row.userAnswer}</p>
          <p className="text-ink-muted">{row.status === 'SUBMITTED' ? '待批改' : row.status === 'GRADING_FAILED' ? '批改失败'
            : row.score === null ? '暂无分数' : `得分 ${Math.round(row.score * 100)}%`}</p>
          {row.grading && <p>反馈 · {row.grading.feedback}</p>}
        </div>)}
        {'reviewed' in entry && (entry.reviewed
          ? <Solution question={entry.question} />
          : <p className="text-ink-muted">暂无可用的判分记录，参考答案保持隐藏。</p>)}
      </article>;
    })}
  </div>;
}

function SavedTask({ userId, language, taskId }: Scope & { taskId: string }) {
  const task = useGenerationTaskQuery(userId, taskId, language, false);
  const [selected, setSelected] = useState<string>();
  if (task.isError) return <div role="alert">
    <p>{task.error.message}</p>
    <Button variant="outline" onClick={() => void task.refetch()}>重新读取任务详情</Button>
  </div>;
  if (!task.data) return <p role="status">正在读取任务详情…</p>;
  const { papers, usage, objective } = task.data;
  const paper = papers.find(p => p.paperId === selected);
  return <div className="space-y-3">
    <p>{objective && `${objective} · `}{status(task.data)} · 已出 {usage.usedQuestions} 题 · {papers.length} 份试卷</p>
    {task.data.status !== 'COMPLETED' ? <p>仅已完成的任务可以查看试卷。</p>
      : papers.length === 0 ? <p>此任务没有保存试卷。</p> : <>
        <div className="flex flex-wrap gap-2">
          {papers.map(p => <Button key={p.paperId} variant={p === paper ? 'default' : 'outline'}
            onClick={() => setSelected(p.paperId)}>{p.title} · {p.questionIds.length} 题</Button>)}
        </div>
        {paper && <SavedPaper audio={task.data.audio} key={paper.paperId} userId={userId} language={language} taskId={taskId} paperId={paper.paperId} />}
      </>}
  </div>;
}

function BudgetPreview({ userId, language }: Scope) {
  const plan = usePresetPlan(userId, language);
  return <div className="space-y-3 rounded-xl border border-line p-3">
    <p>预览只计算题量和音频上限，不创建任务，不调用模型。</p>
    <PresetFields plan={plan} />
  </div>;
}

export default function LocalGeneration({ userId, language }: Scope) {
  const list = useGenerationTasksQuery(userId, language);
  const [planning, setPlanning] = useState(false);
  const [selected, setSelected] = useState<string>();
  return <section aria-label="出题历史" className="space-y-3 rounded-2xl border border-line p-4 text-sm">
    <h2 className="text-base font-semibold">出题历史</h2>
    <p className="text-ink-muted">已完成的试卷可离线作答。客观题和精确匹配的短答即时判分，其他作答请在完整模式中批改。</p>
    <Button variant="outline" aria-expanded={planning} onClick={() => setPlanning(!planning)}>
      {planning ? '收起预算预览' : '预览出题预算'}
    </Button>
    {planning && <BudgetPreview userId={userId} language={language} />}
    {list.isPending && <p role="status">正在读取出题任务…</p>}
    {list.isError ? <div role="alert">
      <p>{list.error.message}</p>
      <Button variant="outline" onClick={() => void list.refetch()}>重新读取出题任务</Button>
    </div> : list.data && <>
      {list.data.length === 0 && <p>当前语种还没有出题任务。</p>}
      <div className="flex flex-wrap gap-2">
        {list.data.map((task, i) => <Button key={task.taskId} variant={selected === task.taskId ? 'default' : 'outline'}
          onClick={() => setSelected(task.taskId)}>
          {task.targetLevel} · {status(task)} · {task.paperCount} 卷 · #{i + 1}
        </Button>)}
      </div>
      {selected && list.data.some(t => t.taskId === selected) &&
        <SavedTask key={selected} userId={userId} language={language} taskId={selected} />}
    </>}
  </section>;
}
