import type { Dispatch, SetStateAction } from 'react';
import { useStudySessionStore } from '../../stores/useStudySessionStore.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { Button } from '../ui/button.js';

/** 引用只在当前阅读会话中预览。由用户插入输入框，自行编辑和发送。 */
export function ReadingQuote({ setInput }: { setInput: Dispatch<SetStateAction<string>> }) {
  const quote = useStudySessionStore(s => s.readingQuote);
  const clear = useStudySessionStore(s => s.clearReadingQuote);
  const profile = useUserProfileStore(s => s.profile);
  if (!quote || quote.userId !== profile.userId || quote.language !== profile.targetLanguage.toUpperCase()) return null;

  const insert = () => {
    const prompt = `请结合《${quote.title}》解释这段原文的含义和用法。\n「${quote.text}」`;
    setInput(draft => draft ? draft + '\n' + prompt : prompt);
    clear();
  };

  return (
    <section aria-label="阅读引用" className="mx-3 mb-2 space-y-2 rounded-xl border border-line bg-surface-dim p-3">
      <p className="truncate text-xs text-ink-ghost">选自《{quote.title}》</p>
      <blockquote className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-sm text-ink">{quote.text}</blockquote>
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={clear}>移除引用</Button>
        <Button size="sm" onClick={insert}>插入草稿</Button>
      </div>
    </section>
  );
}
