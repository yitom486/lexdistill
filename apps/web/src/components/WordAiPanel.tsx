import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { VocabularyEntry } from '@lexdistill/protocol';
import { WordTutorPanel } from './WordTutorPanel.js';
import { QUERY_KEYS } from '../queries/query-keys.js';
import { getWordUsageList } from '../queries/vocabulary.js';

/** 单词内嵌 AI 面板：对话直接长在详情里；模型工具写入后由调用方刷新查询即时呈现。 */
export function WordAiPanel({ word }: { word: VocabularyEntry }) {
  const client = useQueryClient();
  const usage = useMemo(() => getWordUsageList(word.sources).join('；'), [word]);
  const presets = useMemo(() => [`「${word.word}」在日常生活中到底该怎么用？`, `这个词有哪些最常用的搭配？`, `它和相近词有什么区别？`], [word.word]);
  const handleComplete = useCallback(() => { void client.invalidateQueries({ queryKey: QUERY_KEYS.VOCABULARY }); }, [client]);
  return <WordTutorPanel
    target={{ word: word.word, reading: word.reading, meaning: word.meaning, usage }}
    vocabularyTarget={{ vocabularyId: word.id, language: word.language }}
    generatePrompt={`请为「${word.word}」（${word.reading || '无读音'}）生成中文讲解并保存。`}
    showGenerate={!word.learning}
    ariaLabel={`AI 追问：${word.word}`}
    inputPlaceholder="继续追问这个词…"
    presets={presets}
    requiredTools={['vocabulary.learning.context', 'vocabulary.learning.submit', 'dictionary.lookup']}
    onComplete={handleComplete}
  />;
}
