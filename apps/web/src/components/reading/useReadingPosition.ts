import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import type { ReadingPassageSet } from '@lexdistill/protocol';
import { createReadingPosition, type ReadingOrigin, type ReadingPosition } from '../../stores/reading-session.js';
import { useReadingSetsQuery } from '../../queries/reading-news-queries.js';

export function useReadingPosition(userId: string, language: ReadingPassageSet['language']) {
  const store = useMemo(() => createReadingPosition(userId, language), [userId, language]);
  const position = useStore(store);
  const { origin } = position;
  const setsQuery = useReadingSetsQuery(origin, language, userId);
  const combinedSets = setsQuery.data ?? [];
  const preferredId = position[origin];
  const activeSet = combinedSets.find(set => set.id === preferredId) ?? combinedSets[0];
  const [failedStore, setFailedStore] = useState<typeof store | null>(null);
  const save = useCallback((next: Partial<ReadingPosition>) => {
    try {
      store.setState(next);
      setFailedStore(store.persist ? null : store);
    } catch {
      // 本次选择已在内存生效，存储失败不阻止继续阅读。
      setFailedStore(store);
    }
  }, [store]);

  // 首次打开也固定篇目，避免刷新后新增的文章挤走当前作答。加载中不覆盖上次位置。
  useEffect(() => {
    if (!setsQuery.isSuccess || setsQuery.isFetching || !activeSet || preferredId === activeSet.id) return;
    save({ [origin]: activeSet.id });
  }, [activeSet, preferredId, origin, setsQuery.isSuccess, setsQuery.isFetching, save]);

  return {
    origin, setsQuery, combinedSets, activeSet,
    positionError: failedStore === store,
    setOrigin: (next: ReadingOrigin) => save({ origin: next }),
    setActiveSetId: (id: string) => save({ [origin]: id }),
  };
}
