import React, { useState } from 'react';
import { toast } from 'sonner';
import { Check, Pencil, X, Inbox } from 'lucide-react';
import { Button } from './ui/button.js';
import { Badge } from './ui/badge.js';
import { sound } from '../utils/audio.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import { useCardDraftsQuery, useUpdateCardDraftMutation, useAcceptCardDraftMutation, useDismissCardDraftMutation, type CardDraftItem } from '../queries/flashcards-drafts.js';

const SOURCE_LABEL: Record<string, string> = {
  'ai-enrich': 'AI 抽词',
  agent: 'AI 助手',
  import: '导入',
};

function DraftRow({ draft, readOnly, offline, refresh }: {
  draft: CardDraftItem; readOnly: boolean; offline: boolean; refresh: () => void;
}) {
  const update = useUpdateCardDraftMutation();
  const accept = useAcceptCardDraftMutation();
  const dismiss = useDismissCardDraftMutation();
  const [base, setBase] = useState<CardDraftItem>();
  const editing = !!base && !readOnly;
  const [headword, setHeadword] = useState('');
  const [reading, setReading] = useState('');
  const [meaningsText, setMeaningsText] = useState('');
  const busy = update.isPending || accept.isPending || dismiss.isPending;
  const failure = update.error ?? accept.error ?? dismiss.error;
  const target = { draftId: draft.id, language: draft.language, expectedUpdatedAt: draft.updatedAt };
  const conflict = !!base && base.updatedAt !== draft.updatedAt;
  const patch = {
    ...(headword.trim() !== base?.headword ? { headword: headword.trim() } : {}),
    ...(reading.trim() !== base?.reading ? { reading: reading.trim() } : {}),
    ...(meaningsText.trim() !== base?.meanings.join('；')
      ? { meanings: meaningsText.split(/[；;]/).map(m => m.trim()).filter(Boolean) } : {}),
  };
  const canSave = !busy && !conflict && Object.keys(patch).length > 0 && !!headword.trim() &&
    !!(patch.meanings ?? base?.meanings)?.length;

  function reset() {
    update.reset();
    accept.reset();
    dismiss.reset();
  }

  function startEdit() {
    reset();
    setBase(draft);
    setHeadword(draft.headword);
    setReading(draft.reading);
    setMeaningsText(draft.meanings.join('；'));
  }

  function onError(error: Error) {
    if (!offline) {
      sound.playMistake();
      toast.error(error.message);
    }
  }

  const handleSave = () => {
    if (!canSave || !base) return;
    if (!offline) sound.playClick();
    update.mutate({ ...target, expectedUpdatedAt: base.updatedAt, patch }, {
      onSuccess: () => {
        setBase(undefined);
        if (!offline) sound.playCorrect();
        if (!offline) toast.success('草稿已更新（你改过的字段 AI 不再覆盖）');
      },
      onError,
    });
  };

  const handleAccept = () => {
    if (busy || editing) return;
    reset();
    if (!offline) sound.playClick();
    accept.mutate(target, {
      onSuccess: () => {
        if (!offline) sound.playCorrect();
        if (!offline) toast.success(`已入库：${draft.headword}，开始按 FSRS 复习`);
      },
      onError,
    });
  };

  const handleDismiss = () => {
    if (busy || editing) return;
    reset();
    if (!offline) sound.playClick();
    dismiss.mutate(target, {
      onSuccess: () => { if (!offline) toast.success('已丢弃该草稿'); },
      onError,
    });
  };

  return (
    <div className="p-3 rounded-2xl border border-line bg-surface space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-bold text-ink">
          {editing ? (
            <input
              value={headword}
              onChange={(e) => setHeadword(e.target.value)}
              aria-label="草稿词头"
              className="w-32 h-7 px-2 rounded-lg border border-line bg-surface outline-none focus:border-tone-amber-500 text-sm font-bold"
            />
          ) : (
            draft.headword
          )}
        </span>
        {editing ? (
          <input
            value={reading}
            onChange={(e) => setReading(e.target.value)}
            placeholder="读音"
            aria-label="草稿读音"
            className="w-28 h-7 px-2 rounded-lg border border-line bg-surface outline-none focus:border-tone-amber-500 text-xs"
          />
        ) : (
          draft.reading && (
            <span className="text-xs text-ink-ghost">{draft.reading}</span>
          )
        )}
        {draft.partOfSpeech && <Badge variant="secondary">{draft.partOfSpeech}</Badge>}
        <Badge variant="outline">{Object.prototype.hasOwnProperty.call(SOURCE_LABEL, draft.source) ? SOURCE_LABEL[draft.source] : '其他来源'}</Badge>
        {draft.kind === 'sentence' && (
          <Badge variant="amber" title="句子草稿：接受后建成句子卡，不记相遇词">
            句子
          </Badge>
        )}
        {draft.editedFields.length > 0 && (
          <Badge variant="amber" title={`已改字段：${draft.editedFields.join('、')}`}>
            已改
          </Badge>
        )}
        <span className="flex-1" />
        {!readOnly && <>
          {!editing && (
            <Button variant="ghost" size="sm" onClick={startEdit} disabled={busy} title="逐字段修改" aria-label="修改草稿">
              <Pencil className="w-3.5 h-3.5" />
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={handleAccept} disabled={busy || editing} title="接受并入库成卡" aria-label={`接受草稿并入库：${draft.headword}`}>
            <Check className="w-3.5 h-3.5 text-tone-emerald-600" />
            入库
          </Button>
          <Button variant="ghost" size="sm" onClick={handleDismiss} disabled={busy || editing} title="不要这条" aria-label={`丢弃草稿：${draft.headword}`}>
            <X className="w-3.5 h-3.5 text-ink-stone-400" />
          </Button>
        </>}
      </div>
      {editing ? (
        <div className="flex items-center gap-2">
          <input
            value={meaningsText}
            onChange={(e) => setMeaningsText(e.target.value)}
            placeholder={draft.kind === 'sentence' ? '译文' : '释义，用 ； 分隔'}
            aria-label={draft.kind === 'sentence' ? '草稿译文' : '草稿释义'}
            className="flex-1 h-7 px-2 rounded-lg border border-line bg-surface outline-none focus:border-tone-amber-500 text-xs"
          />
          <Button size="sm" disabled={!canSave} onClick={handleSave}>
            保存修改
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => { reset(); setBase(undefined); }}
          >
            取消
          </Button>
        </div>
      ) : (
        <p className="text-xs text-ink-faint">
          {draft.kind === 'sentence' && <span className="text-ink-stone-400">译文：</span>}
          {draft.meanings.join('；')}
        </p>
      )}
      {conflict && <p role="alert">草稿已在其他窗口修改，请取消编辑后核对最新内容。</p>}
      {failure && !conflict && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        {failure.message}
        <Button size="sm" variant="outline" onClick={() => { reset(); refresh(); }}>刷新草稿</Button>
      </div>}
    </div>
  );
}

/** 完整模式与本地复习共用草稿列表及操作。 */
export function CardDraftWorkbench() {
  const shell = useLearningShell();
  return <CardDraftList language={shell.track} />;
}

export function CardDraftList({ language, offline = false }: { language: string; offline?: boolean }) {
  const query = useCardDraftsQuery(undefined, language);
  if (query.isPending) return offline ? <p role="status">正在读取生词草稿…</p> : null;
  const drafts = query.data ?? [];
  if (!query.isError && !drafts.length) {
    return offline ? <p className="text-sm text-ink-muted">暂无待确认的生词或句子。</p> : null;
  }
  return (
    <section aria-label="待确认草稿" className="mb-4 space-y-2 rounded-2xl border border-dashed border-line bg-paper-soft p-4">
      {query.isError && <div role="alert" className="space-y-2">
        <p className="text-sm text-ink">生词草稿读取失败。{query.error.message}</p>
        {query.data !== undefined && <p className="text-xs text-ink-muted">显示上次读取的草稿，可能不是最新。</p>}
        <Button variant="outline" size="sm" onClick={() => void query.refetch()}>重新读取</Button>
      </div>}
      {drafts.length > 0 && <>
        <div className="flex flex-wrap items-center gap-2">
          <Inbox className="h-4 w-4 text-ink-muted" />
          <h3 className="text-sm font-bold text-ink">待确认生词（{drafts.length}）</h3>
          <span className="text-xs text-ink-muted">
            {!query.isError && '确认后才会加入复习。'}
            {drafts.length === 50 && '仅显示最近 50 条。'}
          </span>
        </div>
        <div className={offline ? 'max-h-96 space-y-2 overflow-y-auto' : 'space-y-2'}>
          {drafts.map(d => <DraftRow key={d.id} draft={d} readOnly={query.isError} offline={offline} refresh={() => void query.refetch()} />)}
        </div>
      </>}
    </section>
  );
}
