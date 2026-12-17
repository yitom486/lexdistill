import { useTocModel } from './useTocModel.js';
import { useState, useEffect } from 'react';
import { toast } from 'sonner';
import { useExtractTocWithLlmMutation } from '../../queries/textbook-pipeline.js';
import type { ExtractTocWithLlmResult } from '../../queries/textbook-pipeline.js';
import { nextManualKey } from '../../lib/toc-confirm-state.js';
import {
  validateTocCandidates,
  tocCandidatesFromEntries,
  changeTocCandidateLevel,
  changeTocCandidateType,
  type TocRecognitionCandidate,
} from '../../lib/toc-recognition.js';
import { sound } from '../../utils/audio.js';
import { DEFAULT_USER_ID } from '../../queries/query-keys.js';

export interface TocRecognitionPanelProps {
  userId?: string | undefined;
  traceId?: string | undefined;
  file: File | null;
  filePath: string;
  initialDraft?: ExtractTocWithLlmResult | undefined;
  initialEntries?: TocRecognitionCandidate[] | undefined;
  existingDocInfo?: {
    documentId: string;
    title: string;
    lessonCount: number;
  } | undefined;
  onTocConfirmed?: ((entries: TocRecognitionCandidate[]) => void | Promise<void>) | undefined;
  confirmPending?: boolean;
  onTocInvalidated?: (() => void) | undefined;
}

function candidatesFromDraft(data: ExtractTocWithLlmResult) {
  return tocCandidatesFromEntries(data.entries, 'printed');
}

export function useTocRecognition({
  userId = DEFAULT_USER_ID,
  traceId,
  file,
  filePath,
  initialEntries,
  initialDraft,
  existingDocInfo,
  onTocConfirmed,
  confirmPending = false,
  onTocInvalidated,
}: TocRecognitionPanelProps) {
  const extractLlm = useExtractTocWithLlmMutation(userId);
  const [lastExtractedCount, setLastExtractedCount] = useState<number | null>(null);
  const [extractionStartedAt, setExtractionStartedAt] = useState<number | null>(null);
  const { effectiveRuntimeId, tocReviewModel, tocReviewEffort, setTocReviewModel, setTocReviewRuntimeId, setTocReviewEffort } = useTocModel();
  const effectiveTocReviewModel = tocReviewModel || '__default__';
  const effectiveTocReviewEffort = tocReviewEffort || '__default__';

  const hasInitial = Boolean(initialEntries && initialEntries.length > 0);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [pageOffset, setPageOffset] = useState(initialDraft?.pageOffset ?? initialDraft?.tocEndPage);
  const [entries, setEntries] = useState<TocRecognitionCandidate[]>(() => initialEntries ?? (initialDraft ? candidatesFromDraft(initialDraft) : []));
  const [scanned, setScanned] = useState(hasInitial || Boolean(initialDraft));
  const [confirmed, setConfirmed] = useState(hasInitial);
  const [message, setMessage] = useState<string | null>(() => initialDraft
    ? initialDraft.smart?.kind === 'review' ? initialDraft.smart.reason : '未取得自动核对结果，请手动确认目录。'
    : null);

  // 当外部 initialEntries 传入或发生变动时同步（如一键载入已存大纲）
  useEffect(() => {
    if (initialEntries && initialEntries.length > 0) {
      setEntries(initialEntries);
      setScanned(true);
      setConfirmed(true);
    }
  }, [initialEntries]);

  const hasSource = Boolean(file || filePath.trim());

  const clearScan = () => {
    setPageOffset(undefined);
    onTocInvalidated?.();
    setEntries([]);
    setScanned(false);
    setConfirmed(false);
    setMessage(null);
  };

  const invalidate = () => {
    onTocInvalidated?.();
    setConfirmed(false);
    setMessage(null);
  };

  const updateEntry = (key: string, patch: Partial<TocRecognitionCandidate>) => {
    setEntries((previous) => previous.map((entry) => (entry.key === key ? { ...entry, ...patch } : entry)));
    invalidate();
  };

  const useDefaultRange = () => { setStart(''); setEnd(''); clearScan(); };

  /**
   * 阶段二：由大模型对确定的目次页进行深度语义解析与结构化提取
   */
  const handleLlmExtractToc = () => {
    if (!hasSource || extractLlm.isPending) return;
    const startPage = Number(start.trim());
    const endPage = Number(end.trim());

    const hasRange = Boolean(start.trim() || end.trim());
    if (hasRange && (!start.trim() || !end.trim() || !Number.isSafeInteger(startPage) || !Number.isSafeInteger(endPage) || startPage < 1 || endPage < startPage)) {
      setMessage('请填写完整、递增的正整数页码范围；留空时使用前 30 页'); sound.playMistake(); return;
    }

    sound.playClick();
    clearScan();
    setLastExtractedCount(null);
    setExtractionStartedAt(Date.now());

    const vars = {
      ...(file ? { file } : { filePath: filePath.trim() }),
      ...(traceId ? { traceId } : {}),
      ...(hasRange ? { startPage, endPage } : {}),
      ...(effectiveTocReviewModel !== '__default__' ? { model: effectiveTocReviewModel } : {}),
      ...(tocReviewEffort ? { effort: tocReviewEffort } : {}),
      // 教材目录 lane 跟随所选运行时（缺席走默认 codex-native）。
      ...(effectiveRuntimeId ? { runtimeId: effectiveRuntimeId } : {}),
    };

    extractLlm.mutate(vars, {
      onSuccess: (data) => {
        sound.playCorrect();
        if (!data.entries || data.entries.length === 0) {
          setMessage('大模型在该页码范围内未识别出有效课次条目，请核实页码是否准确');
          sound.playMistake();
          return;
        }

        const candidates = candidatesFromDraft(data);
        setPageOffset(data.pageOffset ?? data.tocEndPage);

        setEntries(candidates);
        setScanned(true);
        setLastExtractedCount(candidates.length);
        toast.success(`大模型成功识别出 ${candidates.length} 条规范课次大纲！`);
      },
      onError: (err) => {
        setMessage(err instanceof Error ? err.message : '大模型提炼目录失败，请检查页码范围后重试');
        sound.playMistake();
      },
    });
  };

  const confirm = async () => {
    const error = validateTocCandidates(entries);
    if (error) {
      setMessage(error);
      sound.playMistake();
      return;
    }
    setMessage(null);
    // Apply one offset to both endpoints after any edits to the printed page numbers.
    const offset = pageOffset ?? Number(end);
    const defaultEntries = entries.map(entry => entry.physicalPage !== undefined ? entry : {
      ...entry, physicalPage: Number(entry.printedPage) + offset,
      ...(entry.endPage !== undefined ? { endPage: entry.endPage + offset } : {}),
    });
    try {
      await onTocConfirmed?.(defaultEntries);
      setEntries(defaultEntries); setConfirmed(true); sound.playCorrect();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : '目录保存失败，请重试'); sound.playMistake();
    }
  };

  const changeLevel = (key: string, level: number) => {
    setEntries(previous => changeTocCandidateLevel(previous, key, level)); invalidate();
  };
  const changeType = (key: string, type: 'unit' | 'lesson' | 'section') => {
    setEntries(previous => changeTocCandidateType(previous, key, type)); invalidate();
  };
  const removeEntry = (key: string) => { setEntries(previous => previous.filter(entry => entry.key !== key)); invalidate(); };
  const addEntry = () => {
    setEntries(previous => [...previous, { key: nextManualKey(previous), title: '', printedPage: '', kind: 'lesson', level: 1, confidence: null }]); invalidate();
  };
  return { start, end, setStart, setEnd, entries, scanned, confirmed, message, tocReviewEffort, setTocReviewEffort,
    extractLlm, effectiveTocReviewModel, setTocReviewModel, hasSource, clearScan,
    useDefaultRange, handleLlmExtractToc, confirm, updateEntry, changeLevel, changeType, removeEntry, addEntry,
    userId, traceId, lastExtractedCount, extractionStartedAt, isExtracting: extractLlm.isPending,
    tocReviewRuntimeId: effectiveRuntimeId, setTocReviewRuntimeId };
}
