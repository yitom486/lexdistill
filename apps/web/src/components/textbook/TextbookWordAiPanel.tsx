import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { LessonContent } from '@lexdistill/document-model';
import { WordTutorPanel } from '../WordTutorPanel.js';
import { QUERY_KEYS } from '../../queries/query-keys.js';

type TextbookWordRow = LessonContent['vocabularies'][number];

/** 教材行内嵌 AI 面板：长在生词行下；保存后刷新词汇库与教材词表查询即时呈现。 */
export function TextbookWordAiPanel({ row }: { row: TextbookWordRow }) {
  const client = useQueryClient();
  const target = useMemo(() => ({
    word: row.surface,
    reading: row.reading ?? '',
    meaning: row.gloss ?? '',
    usage: [row.gloss, ...(row.examples ?? []).map(e => e.text)].filter((text): text is string => !!text).join('；'),
  }), [row]);
  const handleComplete = useCallback(() => {
    void client.invalidateQueries({ queryKey: QUERY_KEYS.VOCABULARY });
    void client.invalidateQueries({ queryKey: QUERY_KEYS.WORDLISTS });
  }, [client]);
  return <WordTutorPanel
    target={target}
    vocabularyTarget={{ textbookVocabularyId: row.id }}
    generatePrompt={`请结合本课用法讲解「${row.surface}」（${row.reading || '无读音'}）并保存讲解。`}
    showGenerate
    ariaLabel={`AI 讲透：${row.surface}`}
    inputPlaceholder={`继续追问「${row.surface}」…`}
    requiredTools={['vocabulary.learning.context', 'vocabulary.learning.submit', 'dictionary.lookup']}
    onComplete={handleComplete}
  />;
}
