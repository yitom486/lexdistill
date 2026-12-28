import { ArrowLeft, ArrowRight, BookOpen } from 'lucide-react';
import { Button } from '../../ui/button.js';
import { Badge } from '../../ui/badge.js';
import { emptyStats, type ChapterStats } from '../../../platform/textbook-shelf.js';
import type { LibraryEntry } from './library-view.js';

export function TextbookChapterList({ book, stats, rememberedChapterId, onSelect, onBack }: {
  book: LibraryEntry;
  stats?: Map<string, ChapterStats> | undefined;
  rememberedChapterId: string | undefined;
  onSelect: (chapterId: string) => void;
  onBack: () => void;
}) {
  return (
    <section className="space-y-6" data-testid="textbook-chapter-list">
      <Button variant="outline" size="sm" onClick={onBack}>
        <ArrowLeft className="h-4 w-4" />
        返回教材首页
      </Button>
      <header className="space-y-3">
        <h2 className="flex items-center gap-3 font-serif text-3xl font-bold">
          <BookOpen className="h-7 w-7 shrink-0 text-accent-ink" />
          {book.title}
        </h2>
        <p className="text-sm text-ink-muted">共 {book.chapters.length} 个章节，选择想学习的章节。</p>
      </header>
      <div className="grid gap-3">
        {book.chapters.map((chapter) => {
          const subtitle = 'subtitle' in chapter ? chapter.subtitle : chapter.subTitle !== chapter.title ? chapter.subTitle : '';
          const content = 'content' in chapter ? chapter.content : undefined;
          const totals = content ? {
            articles: content.articles.length, grammar: content.grammar.length, vocabulary: content.vocabulary.length,
            sentences: content.sentences.length, exercises: content.exercises.length, material: !!content.material,
          } : stats && (stats.get(chapter.id) ?? emptyStats);
          const counts = totals ? [
            totals.articles ? `文章与会话 ${totals.articles}` : '',
            totals.vocabulary ? `词汇 ${totals.vocabulary}` : '',
            totals.grammar ? `知识点 ${totals.grammar}` : '',
            totals.sentences ? `句子 ${totals.sentences}` : '',
            totals.exercises ? `练习 ${totals.exercises}` : '',
            totals.material ? '整理材料' : '',
          ].filter(Boolean) : [];
          return (
            <Button
              key={chapter.id}
              variant="outline"
              className="h-auto justify-between gap-4 whitespace-normal p-5 text-left"
              aria-label={`学习章节：${chapter.title}`}
              onClick={() => onSelect(chapter.id)}
            >
              <span className="space-y-2">
                <span className="block text-base font-semibold">{chapter.title}</span>
                {subtitle && (
                  <span className="block text-sm text-ink-muted">{subtitle}</span>
                )}
                <span className="block text-xs text-ink-muted">
                  {totals && (counts.length ? counts.join(' · ') : '暂无学习内容')}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-3">
                {chapter.id === rememberedChapterId && (
                  <Badge variant="amber">上次浏览</Badge>
                )}
                <ArrowRight className="h-4 w-4" />
              </span>
            </Button>
          );
        })}
      </div>
      {!book.chapters.length && (
        <p className="rounded-2xl border border-line-soft p-8 text-center text-sm text-ink-muted">
          这本教材还没有章节。
        </p>
      )}
    </section>
  );
}
