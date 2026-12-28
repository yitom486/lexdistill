import React, { useState } from 'react';
import type { ShelfBook } from '../platform/textbook-shelf.js';
import { useReadingLesson } from './textbook/useReadingLesson.js';
import { useLessonStatsQuery } from '../queries/textbook-reading.js';
import { sound } from '../utils/audio.js';
import { usePipelineJobStore } from '../stores/usePipelineJobStore.js';
import { TextbookImporterModal } from './TextbookImporterModal.js';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { useTextbookShelfQuery } from '../queries/textbook-library.js';
import { BookReadStatus, ReadingPositionStatus } from './textbook/BookReadStatus.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { useVocabularyQuery } from '../queries/vocabulary.js';
import { pickDefaultTextbook, targetLanguageToFilter } from '../lib/textbook-default.js';
import { Button } from './ui/button.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.js';
import { StoredCurriculumHeader, type LanguageFilter } from './textbook/StoredCurriculumHeader.js';
import { StoredLessonList } from './textbook/StoredLessonList.js';
import { StoredLessonDetail, type LessonSubTab } from './textbook/StoredLessonDetail.js';
import { useStoredLessonActions } from './textbook/useStoredLessonActions.js';
import { useStoredReadingEffects } from './textbook/useStoredReadingEffects.js';

interface TextbookCurriculumProps {
  onStartLessonQuiz: (lessonId: string, lessonTitle: string) => void;
  onAddCardFromTextbook: (vocab: { front: string; back: string; category: string; prompt: string }) => Promise<unknown>;
  onAddCardsBatch?: (cards: { front: string; back: string; category: string; prompt: string }[]) => void | Promise<unknown>;
  onAskAiTutor?: (selectedText: string, contextPrompt: string) => void;
}

const TextbookLearningPreview = import.meta.env?.DEV ? React.lazy(() =>
  import('./textbook/preview/TextbookLearningPreview.js').then(module => ({ default: module.TextbookLearningPreview }))
) : null;

export function TextbookCurriculum(props: TextbookCurriculumProps) {
  const userId = useUserProfileStore(s => s.profile.userId) || DEFAULT_USER_ID;
  return TextbookLearningPreview
    ? <React.Suspense fallback={<p className="p-6 text-sm text-ink-muted">正在打开教材学习页面…</p>}><TextbookLearningPreview {...props} /></React.Suspense>
    : <StoredTextbookCurriculum key={userId} {...props} userId={userId} />;
}

function StoredTextbookCurriculum({
  userId,
  onStartLessonQuiz,
  onAddCardFromTextbook,
  onAskAiTutor,
}: TextbookCurriculumProps & { userId: string }) {
  const textbooksQuery = useTextbookShelfQuery(userId);
  const booksList = textbooksQuery.data ?? [];
  const targetLanguage = useUserProfileStore((s) => s.profile.targetLanguage);
  const [selectedBookId, setSelectedBookId] = useState<string>('');
  const isImporterOpen = usePipelineJobStore((s) => s.isImporterModalOpen);
  const setIsImporterOpen = usePipelineJobStore((s) => s.setIsImporterModalOpen);
  // B：默认跟轨道（ja→JA/en→EN/ko→KO，不要 ALL），ALL 仍在下拉里可手选。
  const [languageFilter, setLanguageFilter] = useState<LanguageFilter>(
    () => targetLanguageToFilter(targetLanguage)
  );

  const filteredBooks = booksList.filter((b) => {
    if (languageFilter === 'ALL') return true;
    return (b.language || 'JA') === languageFilter;
  });

  const entry = filteredBooks.find(book => book.documentId === selectedBookId)
    ?? pickDefaultTextbook(filteredBooks, languageFilter);

  React.useEffect(() => {
    if (entry && !selectedBookId) setSelectedBookId(entry.documentId);
  }, [entry, selectedBookId]);

  const openImporter = () => {
    sound.playClick();
    setIsImporterOpen(true);
  };

  const selectBook = (id: string) => {
    sound.playClick();
    setSelectedBookId(id);
  };

  const changeFilter = (next: LanguageFilter) => {
    setLanguageFilter(next);
    setSelectedBookId('');
  };

  // 导入器在空库与有书分支都要挂载（共用同一元素，不复制接线）。
  const importerModal = (
    <TextbookImporterModal
      isOpen={isImporterOpen}
      onClose={() => setIsImporterOpen(false)}
      existingBooks={booksList.map(book => ({
        documentId: book.documentId, title: book.shortTitle || book.title, lessons: book.chapters.length,
      }))}
      onSelectBook={(documentId) => {
        setSelectedBookId(documentId);
        setIsImporterOpen(false);
        sound.playCorrect();
      }}
    />
  );

  // 加载/失败/成功空各自准确，不以空库掩盖失败
  if (textbooksQuery.isPending) {
    return (
      <div className="p-10 text-center space-y-3">
        <p role="status" className="text-sm text-ink-stone-500">
          正在读取教材库…
        </p>
      </div>
    );
  }
  if (textbooksQuery.isError && !booksList.length) {
    return (
      <div className="p-10 text-center space-y-3">
        <p role="alert" className="text-sm text-ink-stone-500">
          教材库读取失败，请重试。
        </p>
        <Button type="button" size="sm" variant="outline" onClick={() => void textbooksQuery.refetch()} className="gap-1 text-xs">
          重新读取
        </Button>
      </div>
    );
  }

  if (!entry) {
    return (
      <div className="p-10 text-center space-y-3">
        <p className="text-sm text-ink-stone-500">
          {booksList.length ? '当前语种没有教材，可切换语种或导入教材。' : '暂无教材，可导入教材开始学习。'}
        </p>
        {booksList.length > 0 && <Select value={languageFilter} onValueChange={value => { if (value) changeFilter(value as LanguageFilter); }}>
          <SelectTrigger aria-label="教材语种" className="mx-auto w-40"><SelectValue>{({ ALL: '全部语种', JA: '日语', EN: '英语', KO: '韩语' })[languageFilter]}</SelectValue></SelectTrigger>
          <SelectContent>{(['ALL', 'JA', 'EN', 'KO'] as const).map(value => <SelectItem key={value} value={value}>{({ ALL: '全部语种', JA: '日语', EN: '英语', KO: '韩语' })[value]}</SelectItem>)}</SelectContent>
        </Select>}
        <button
          type="button"
          onClick={openImporter}
          className="text-xs font-semibold text-accent-ink-warm underline underline-offset-4"
        >
          打开教材导入器
        </button>
        {/* 注意：导入器必须在 early return 内也挂载，否则空库时点击无反应 */}
        {importerModal}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {textbooksQuery.isError && <p role="alert" className="text-xs text-ink-ghost">教材更新失败，以下是已读取内容。<Button size="sm" variant="outline" onClick={() => void textbooksQuery.refetch()}>重新读取</Button></p>}
      {/* 顶部教材选择器与信息栏 */}
      <StoredCurriculumHeader
        filteredBooks={filteredBooks}
        currentBook={entry}
        languageFilter={languageFilter}
        onFilterChange={changeFilter}
        selectedBookId={entry.documentId}
        onSelectBook={selectBook}
        onOpenImporter={openImporter}
      />

      <StoredBookReader key={entry.documentId} entry={entry} userId={userId}
        onStartLessonQuiz={onStartLessonQuiz} onAddCardFromTextbook={onAddCardFromTextbook}
        {...(onAskAiTutor ? { onAskAiTutor } : {})} />

      {/* 导入教材模态框 */}
      {importerModal}
    </div>
  );
}

// Remount per document so two imports of the same AST never share restoration or lesson state.
function StoredBookReader({
  userId, entry, onStartLessonQuiz, onAddCardFromTextbook, onAskAiTutor,
}: TextbookCurriculumProps & { userId: string; entry: ShelfBook }) {
  const { position, nodeId, choose, detail } = useReadingLesson(entry, userId);
  const { book: currentBook, lesson: currentLesson } = detail;
  const [lessonSubTab, setLessonSubTab] = useState<LessonSubTab>('READER');
  const stats = useLessonStatsQuery(entry, userId);
  const vocabularyQuery = useVocabularyQuery(entry.language?.toLowerCase(), currentLesson
    ? { documentId: entry.documentId, chapterId: currentLesson.id } : {}, !!currentLesson?.vocabularies.length);

  useStoredReadingEffects({ userId, currentBook, currentLesson, position });

  const actions = useStoredLessonActions({
    currentBook,
    currentLesson,
    vocabularyEntries: vocabularyQuery.data ?? [],
    onStartLessonQuiz,
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-4 space-y-2">
        {stats.isError && <p role="alert">目录统计读取失败。
          <Button variant="outline" onClick={() => void stats.refetch()}>重新读取统计</Button>
        </p>}
        <StoredLessonList lessons={entry.chapters} stats={stats.data} current={currentLesson}
          selectedLessonId={nodeId} onSelect={choose} />
      </div>
       {/* 右侧：课文精读 / 词汇 / 文法 / 专属测验（划选查词域：语种由课本声明） */}
      <div
        className="lg:col-span-8 space-y-4"
        data-lookup-scope={entry.language?.toLowerCase() ?? 'ja'}
      >
          <ReadingPositionStatus position={position} />
          <BookReadStatus detail={detail} />
          {currentBook && currentLesson && <StoredLessonDetail
          userId={userId}
          book={currentBook}
          lesson={currentLesson}
          subTab={lessonSubTab}
          onSubTabChange={setLessonSubTab}
          actions={actions}
          onAddCardFromTextbook={onAddCardFromTextbook}
          onStartLessonQuiz={onStartLessonQuiz}
          {...(onAskAiTutor ? { onAskAiTutor } : {})}
        />}
          {!entry.chapters.length && <p className="text-sm text-ink-ghost">本教材暂无课次，可选择其他教材或打开导入器。</p>}
      </div>
    </div>
  );
}
