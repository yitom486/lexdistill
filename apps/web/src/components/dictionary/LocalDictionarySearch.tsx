import { useState } from 'react';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { DEFAULT_USER_ID } from '../../queries/query-keys.js';
import { useCollectDictionaryEntryMutation, useLocalDictionaryLookup } from '../../queries/dictionary-queries.js';
import { useMarkCardStudiedMutation } from '../../queries/cards-mistakes-questions.js';
import { Button } from '../ui/button.js';
import { DictionarySearchForm } from './DictionarySearchForm.js';

const matchLabels = { direct: '直接匹配', inflection: '词形还原', fullText: '全文搜索' };

export function LocalDictionarySearch({ language }: { language: TrackLanguage }) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const lookup = useLocalDictionaryLookup(language, query);
  const collect = useCollectDictionaryEntryMutation(language, DEFAULT_USER_ID);
  const study = useMarkCardStudiedMutation(language, DEFAULT_USER_ID);
  const submit = (value: string) => {
    if (!value || lookup.isFetching) return;
    if (value === query && value.length <= 64) void lookup.refetch();
    else setQuery(value);
  };
  return (
    <section aria-label="本机查词" className="space-y-3 rounded-2xl border border-line p-4">
      <DictionarySearchForm
        language={language} title="本机查词" helper="先查词头、读音和罗马字，再尝试还原原形，最后搜索释义。查词记录不会保存。"
        input={input} setInput={setInput} onSubmit={submit} lookupFetching={lookup.isFetching}
      />
      {query.length > 64 && <p role="alert">查询内容最多 64 个字符。</p>}
      {lookup.isFetching && <p role="status">正在查询「{query}」…</p>}
      {lookup.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>本机查词失败。{lookup.error.message}</span>
          <Button size="sm" variant="outline" disabled={lookup.isFetching} onClick={() => void lookup.refetch()}>重试查词</Button>
        </div>
      )}
      {lookup.isSuccess && !lookup.isFetching && (
        <>
          <p role="status" className="text-sm text-ink-muted">
            {lookup.data.kind === 'none'
              ? `「${query}」没有找到可用词条。`
              : `「${query}」的${matchLabels[lookup.data.kind]}结果`}
          </p>
          <ul className="max-h-72 divide-y divide-line overflow-y-auto">
            {lookup.data.entries.map(entry => (
              <li key={entry.id} className="space-y-1 break-words py-2 text-sm">
                <div className="flex flex-wrap items-baseline gap-2">
                  <strong className="text-base">{entry.headword}</strong>
                  {entry.reading && <span>{entry.reading}</span>}
                  {entry.romanization && <span>{entry.romanization}</span>}
                  {entry.partOfSpeech && <span>{entry.partOfSpeech}</span>}
                  {entry.frequency !== undefined && <span title="词频排名">#{entry.frequency}</span>}
                  {collect.variables === entry.id && collect.isSuccess ? (
                    <>
                      <span className="ml-auto text-xs text-accent-ink" role="status">
                        {collect.data.created ? '已加入生词本' : '已在生词本中'}
                      </span>
                      {collect.data.card.studiedAt || study.data?.cardId === collect.data.card.id ? (
                        <span role="status" className="text-xs text-accent-ink">已讲透</span>
                      ) : (
                        <Button type="button" variant="outline" size="sm" disabled={study.isPending}
                          onClick={() => study.mutate(collect.data.card.id)}>
                          {study.isPending ? '正在标记…' : '我已学懂，标记讲透'}
                        </Button>
                      )}
                      {study.isError && study.variables === collect.data.card.id && (
                        <p role="alert">{study.error.message}</p>
                      )}
                    </>
                  ) : (
                    <Button type="button" variant="outline" size="sm" className="ml-auto"
                      disabled={collect.isPending || study.isPending} onClick={() => collect.mutate(entry.id)}>
                      {collect.variables === entry.id && collect.isPending ? '正在加入…' : '加入生词本'}
                    </Button>
                  )}
                </div>
                {collect.variables === entry.id && collect.isError && <p role="alert">{collect.error.message}</p>}
                {entry.inflectionNote && <p className="text-xs text-accent-ink">{entry.inflectionNote}</p>}
                <p>{entry.meanings.join('；') || '暂无释义'}</p>
                <p className="text-xs text-ink-muted">{entry.sourceLabel} · {entry.licenseNote}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
