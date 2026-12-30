import { ChatComposer } from '@yitom/chat-ui';
import { useState } from 'react';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { useLocalTutor } from '../../queries/local-tutor.js';
import { Button } from '../ui/button.js';

const sharedData = {
  skillTotals: '已练习的技能数、作答数、答对数和正确率',
  weakSkills: '最多三项薄弱技能的编号、作答数和答对数',
  dueCards: '到期卡片数',
};

export default function LocalTutor({ language, visible }: { language: TrackLanguage; visible: boolean }) {
  const [draft, setDraft] = useState('');
  const [enableLearning, setEnableLearning] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const { query, change } = useLocalTutor(language, visible);
  if (!visible) return null;
  const data = query.data;
  const current = data?.turns.at(-1);
  const savedId = data?.savedId;
  const learning = data && (current || savedId) ? data.learning : enableLearning;
  const approval = data?.approval;
  const running = data?.phase === 'running';
  const busy = running || data?.phase === 'stopping';
  const locked = busy || change.isPending || query.isError;
  const clearDraft = () => {
    setEnableLearning(false);
    setDraft('');
    setConfirmForget(false);
  };
  const closeSaved = (forget: boolean) => {
    if (savedId && !locked) change.mutate({
      action: 'closeSaved', savedId, previous: current?.id ?? null, forget,
    }, { onSuccess: clearDraft });
  };
  return (
    <section aria-label="AI 导师" className="space-y-4 rounded-2xl border border-line-hairline bg-surface p-4 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">AI 导师 · {savedId ? '长期对话' : '临时对话'}</h2>
        {savedId && <Button variant="outline" disabled={locked}
          onClick={() => closeSaved(false)}>关闭长期对话</Button>}
        {current && !savedId && <Button variant="outline" disabled={locked}
          onClick={() => change.mutate({ action: 'reset', turnId: current.id }, {
            onSuccess: clearDraft,
          })}>新建对话</Button>}
      </header>
      <p className="rounded-xl bg-surface-dim p-3 text-xs leading-relaxed text-ink-muted">通过本机 Codex 发送你输入的文字。各语种独立，收起后继续回答。
        {savedId ? '长期对话在本机明文保存，最多 20 轮，不查询学情。再次发送时连接原线程。' : '临时对话退出应用后清空。'}</p>
      {data && !current && !savedId && <div className="flex flex-wrap gap-2">
        <Button variant="outline" aria-pressed={learning} disabled={locked} onClick={() => setEnableLearning(!learning)}>
          {learning ? '关闭学情查询' : '开启学情查询'}
        </Button>
        <Button variant="outline" disabled={locked || !!draft} onClick={() => change.mutate({
          action: 'openSaved',
        }, { onSuccess: clearDraft })}>打开长期对话</Button>
      </div>}
      {savedId && current && !busy && <div className="flex flex-wrap items-center gap-2">
        {confirmForget ? <>
          <p role="alert">将删除本机 LexDistill 对话记录。Codex 仍可能保留线程。</p>
          <Button variant="outline" disabled={locked} onClick={() => setConfirmForget(false)}>取消</Button>
          <Button variant="destructive" disabled={locked} onClick={() => closeSaved(true)}>确认清除</Button>
        </> : <Button variant="outline" disabled={locked} onClick={() => setConfirmForget(true)}>清除本地记录</Button>}
      </div>}
      {learning && <p className="text-sm text-ink-muted">本次对话可申请查询当前语种的学情。每次都需你同意，60 秒未处理会自动拒绝。</p>}
      {query.isPending && <p role="status">正在读取对话…</p>}
      {query.isError && <p role="alert">{query.error.message}
        <Button variant="outline" onClick={() => void query.refetch()}>重新读取</Button></p>}
      {data?.turns.map(turn => (
        <article key={turn.id} className="space-y-2 whitespace-pre-wrap break-words border-t border-line py-2">
          <p className="ml-auto w-fit max-w-full rounded-xl bg-selection px-3 py-2 font-medium text-selection-ink">{turn.question}</p>
          {turn.answer && <p>{turn.answer}</p>}
          {turn.cancelled && <p className="text-sm text-ink-muted">已停止</p>}
        </article>
      ))}
      {approval && !query.isError ? (
        <section key={approval.id} aria-label="学情查询授权" className="space-y-2 rounded-lg border border-line p-3">
          <p role="status">是否向 Codex 发送当前语种的{sharedData[approval.tool]}？</p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={change.isPending} onClick={() => change.mutate({
              action: 'answer', turnId: approval.turnId, ticket: approval.id, allow: false,
            })}>拒绝</Button>
            <Button disabled={change.isPending} onClick={() => change.mutate({
              action: 'answer', turnId: approval.turnId, ticket: approval.id, allow: true,
            })}>仅允许这一次</Button>
          </div>
        </section>
      ) : busy && <p role="status">{running ? '正在回答…' : '正在停止…'}</p>}
      {(data?.error || change.error) && <p role="alert">{data?.error || change.error?.message}</p>}
      {data && <ChatComposer
        value={draft} onValueChange={setDraft} aria-label="向导师发消息"
        placeholder="输入想请教的问题" running={busy}
        disabled={confirmForget || change.isPending || query.isError || data.phase === 'failed' || data.phase === 'stopping'}
        onStop={() => {
          if (running && current && !change.isPending) change.mutate({ action: 'stop', turnId: current.id });
        }}
        onSubmit={text => {
          if (confirmForget || !text.trim() || data.phase !== 'ready' || change.isPending || query.isError) return false;
          change.mutate({ action: 'send', previous: current?.id ?? null, text: text.trim(), learning, savedId: data.savedId }, {
            onSuccess: () => setDraft(''),
          });
          return false;
        }}
      />}
    </section>
  );
}
