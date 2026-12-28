import { DEFAULT_AGENT_RUNTIME_ID } from '../../config/agent-runtimes.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { TextbookPipelineSettingsSchema, type TocEntry } from '@lexdistill/document-model';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { usesLocalReview } from '../../platform/local-review.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { getPlatform } from '../../platform/capabilities.js';
import { stripPdfPathQuotes } from '../../lib/pdf-upload-guard.js';
import type { TocRecognitionCandidate } from '../../lib/toc-recognition.js';
import { useTextbookImportInspectionQuery, useSaveTextbookOutlineMutation } from '../../queries/textbook-pipeline.js';
import { useTextbookLessonSlotsQuery, lessonSlotsToTocCandidates } from '../../queries/textbook-slots.js';
import { useImportDocumentMutation } from '../../queries/textbook-library.js';
import { useStartPipelineJobMutation } from '../../queries/pipeline-jobs.js';
import { QUERY_KEYS } from '../../queries/query-keys.js';
import { useSmartTextbookImport } from './useSmartTextbookImport.js';
import { usePipelineJobStore } from '../../stores/usePipelineJobStore.js';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';

export interface TextbookImportSource {
  pdfFile: File | null;
  pdfPath: string;
  setPdfFile: (file: File | null) => void;
  setPdfPath: (path: string) => void;
  docPath: string;
  setDocPath: (path: string) => void;
  docUrl: string;
  setDocUrl: (url: string) => void;
  setParseError: (error: string | null) => void;
  setDocNote: (note: string | null) => void;
}

export function useTextbookImportFlow(source: TextbookImportSource) {
  const path = stripPdfPathQuotes(source.pdfPath);
  const filename = path.split(/[/\\]/).pop() || source.pdfFile?.name || '';
  const sourceKey = path || (source.pdfFile ? `${source.pdfFile.name}:${source.pdfFile.size}:${source.pdfFile.lastModified}` : '');
  const userId = useUserProfileStore(state => state.profile.userId);
  const activeJob = usePipelineJobStore(s => s.activeJob?.userId === userId ? s.activeJob : null);
  const traceId = useMemo(() => {
    const previous = usePipelineJobStore.getState().currentImportTrace;
    return previous?.sourceKey === sourceKey ? previous.traceId : crypto.randomUUID();
  }, [sourceKey]);
  useEffect(() => { if (sourceKey) usePipelineJobStore.getState().setImportTrace({ sourceKey, traceId }); }, [sourceKey, traceId]);
  const [step, setStep] = useState<1 | 2 | 3>(() => activeJob ? 3 : 1);
  const [entries, setEntries] = useState<TocRecognitionCandidate[] | null>(null);
  const [forceOverwrite, setForceOverwrite] = useState(false);
  const [rescanOutline, setRescanOutline] = useState(false);
  const inspection = useTextbookImportInspectionQuery(path ? { userId, filename, filePath: path } : undefined);
  const targetDocument = inspection.isSuccess ? inspection.data.matchedDocument : undefined;
  const displayDocument = targetDocument;
  const matchedId = inspection.data?.matchedDocument?.documentId;
  const previousSource = useRef({ sourceKey, matchedId });
  const slots = useTextbookLessonSlotsQuery(activeJob && step === 3 ? undefined : targetDocument?.documentId, userId);
  const startMutation = useStartPipelineJobMutation(userId);
  const outlineMutation = useSaveTextbookOutlineMutation(userId, inspection.data?.inspectionId);
  const localFiles = usesLocalReview(userId);
  const documentMutation = useImportDocumentMutation(userId);
  const queryClient = useQueryClient();
  const pipelineRuntimeId = usePreferencesStore((s) => s.pipelineRuntimeId);
  const globalRuntimeId = usePreferencesStore((s) => s.agentRuntimeId);
  const effectivePipelineRuntimeId = pipelineRuntimeId || globalRuntimeId || DEFAULT_AGENT_RUNTIME_ID;
  const runtimeModels = usePreferencesStore((s) => s.runtimeModels);
  const runtimeEfforts = usePreferencesStore((s) => s.runtimeEfforts);
  const rawPipelineModel = usePreferencesStore((s) => s.pipelineModel);
  const rawPipelineEffort = usePreferencesStore((s) => s.pipelineEffort);

  const scopedPipelineModel = runtimeModels[effectivePipelineRuntimeId];
  const pipelineModel = scopedPipelineModel !== undefined
    ? scopedPipelineModel
    : (effectivePipelineRuntimeId === DEFAULT_AGENT_RUNTIME_ID ? rawPipelineModel : '');
  const scopedPipelineEffort = runtimeEfforts[effectivePipelineRuntimeId];
  const pipelineEffort = scopedPipelineEffort !== undefined
    ? scopedPipelineEffort
    : (effectivePipelineRuntimeId === DEFAULT_AGENT_RUNTIME_ID ? rawPipelineEffort : '');
  const pipelinePoolSize = usePreferencesStore((s) => s.pipelinePoolSize);
  const pipelineSettings = usePreferencesStore((s) => s.pipelineSettings);
  const pipelineLanguage = usePreferencesStore((s) => s.pipelineLanguage);

  const resetOutline = outlineMutation.reset;
  useEffect(() => {
    const previous = previousSource.current;
    previousSource.current = { sourceKey, matchedId };
    // A file can be replaced in place. Do not carry the old book's chapter IDs
    // or overwrite permission over to a different match at the same path.
    if (previous.sourceKey === sourceKey && (!previous.matchedId || previous.matchedId === matchedId)) return;
    resetOutline();
    setEntries(null); setForceOverwrite(false); setRescanOutline(false); setStep(1);
  }, [sourceKey, matchedId, resetOutline]);

  useEffect(() => {
    if (!rescanOutline && targetDocument?.outlineConfirmed && slots.data?.length) {
      setEntries(current => current ?? lessonSlotsToTocCandidates(slots.data!));
    }
  }, [rescanOutline, targetDocument?.documentId, targetDocument?.outlineConfirmed, slots.data]);

  const browse = async () => {
    try {
      const chosen = await getPlatform().pickFile({ filterName: '教材文件', extensions: localFiles ? ['pdf'] : ['pdf', 'epub', 'mobi'] });
      if (!chosen) return;
      if (localFiles && !/\.pdf$/i.test(chosen)) {
        source.setParseError('文本和电子书请使用下方的本机导入。');
        return;
      }
      source.setPdfFile(null); source.setParseError(null);
      if (/\.(epub|mobi)$/i.test(chosen)) {
        source.setPdfPath(''); source.setDocPath(chosen); source.setDocUrl('');
      } else {
        source.setPdfPath(chosen); source.setDocPath(''); source.setDocUrl('');
      }
    } catch { source.setParseError('无法打开文件选择器，请在下方填写本地教材路径'); }
  };

  const reuseOutline = () => {
    if (slots.isFetching || slots.isError || !slots.data?.length) {
      toast.error('教材目录尚未读取成功，请重新检测后重试'); return;
    }
    setEntries(lessonSlotsToTocCandidates(slots.data)); setStep(3);
  };

  const tocFromCandidates = (candidates: TocRecognitionCandidate[]): TocEntry[] => {
    return candidates.map(entry => {
      return { id: entry.key, title: entry.title.trim(), level: entry.directoryLevel ?? entry.kind, startPage: entry.physicalPage!,
        ...(entry.endPage ? { endPage: entry.endPage } : {}), ...(entry.parentId ? { parentId: entry.parentId } : {}) };
    });
  };

  const confirmOutline = async (candidates: TocRecognitionCandidate[]) => {
    if (!path || candidates.some(entry => !Number.isSafeInteger(entry.physicalPage) || (entry.physicalPage ?? 0) < 1)) {
      throw new Error('请先核对目录条目对应的 PDF 实际页码');
    }
    if (!inspection.isSuccess || inspection.isFetching) throw new Error('请先完成当前 PDF 的检测。');
    const saved = await outlineMutation.mutateAsync({
      traceId,
      ...(targetDocument ? { documentId: targetDocument.documentId } : {}),
      title: targetDocument?.title ?? filename.replace(/\.[^/.]+$/, ''),
      filePath: path, language: pipelineLanguage, tocEntries: tocFromCandidates(candidates),
    });
    if (previousSource.current.sourceKey !== sourceKey) return;
    setEntries(saved.entries.map((entry, index) => ({
      ...candidates[index]!, key: entry.id, directoryLevel: entry.level, physicalPage: entry.startPage,
      ...(entry.endPage ? { endPage: entry.endPage } : {}),
      ...(entry.parentId ? { parentId: entry.parentId } : {}),
    })));
    setStep(3);
    if (saved.warning) toast.warning(saved.warning);
    else toast.success(`目录已保存，共 ${saved.totalEntries} 个一级提取章节`);
  };

  const beginRescan = () => { setRescanOutline(true); setEntries(null); setStep(2); };

  const config = TextbookPipelineSettingsSchema.safeParse({ ...pipelineSettings, poolSize: Number(pipelinePoolSize) });
  const launch = (outline: TocEntry[], smartToken?: string) => {
    if (!config.success) { source.setParseError('提取并发、队列容量或重试预算不符合允许范围'); return; }
    const documentId = targetDocument?.documentId ??
      (outlineMutation.variables?.filePath === path ? outlineMutation.data?.documentId : undefined);
    const tocEntries = outline.map((entry, index) => ({ ...entry, sortOrder: index + 1 }));
    source.setParseError(null);
    startMutation.mutate({
      traceId: smartToken ? traceId : crypto.randomUUID(),
      ...(smartToken ? { smartToken } : documentId ? { documentId } : {}),
      title: targetDocument?.title ?? filename.replace(/\.[^/.]+$/, ''),
      filePath: path, tocEntries, forceOverwrite: smartToken ? false : forceOverwrite, language: pipelineLanguage,
      ...config.data, ...(pipelineModel ? { model: pipelineModel } : {}),
      ...(pipelineEffort ? { effort: pipelineEffort } : {}),
      runtimeId: effectivePipelineRuntimeId,
    }, {
      onSuccess: () => { setStep(3); toast.success('教材提炼已启动，已完成课次会保留'); },
      onError: (error) => source.setParseError(error.message),
    });
  };
  const smart = useSmartTextbookImport({
    userId, path, traceId, language: pipelineLanguage,
    enabled: config.success && inspection.data?.status === 'not_imported' && !inspection.isFetching && !inspection.isError &&
      !targetDocument && !entries && !startMutation.isPending && !outlineMutation.isPending && activeJob?.status !== 'running',
    onReady: result => launch(result.entries, result.token),
    onReview: () => setStep(2),
    onError: source.setParseError,
  });

  const start = () => {
    if (startMutation.isPending || outlineMutation.isPending || activeJob?.status === 'running') return;
    if (!path || !entries?.length) { source.setParseError('请先选择本地 PDF 并确认目录'); return; }
    if (!inspection.isSuccess || inspection.isFetching) { source.setParseError('请先完成当前 PDF 的检测。'); return; }
    if (entries.some((entry) => (entry.physicalPage ?? 0) < 1 || !Number.isSafeInteger(entry.physicalPage))) {
      source.setParseError('请先核对目录条目对应的 PDF 实际页码'); return;
    }
    launch(tocFromCandidates(entries));
  };

  const importDocument = () => {
    const vars = source.docPath.trim() ? { filePath: source.docPath.trim() } : { url: source.docUrl.trim() };
    documentMutation.mutate(vars, {
      onSuccess: (result) => {
        if (result) source.setDocNote(`已导入《${result.title}》，共 ${result.lessons} 课，请在教材列表核对内容`);
      },
      onError: (error) => source.setParseError(error.message),
    });
  };

  const recheck = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TEXTBOOKS }),
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.DOCUMENTS }),
    ]);
  };

  return {
    userId, localFiles, path, filename, sourceKey, traceId, step, setStep, entries, setEntries, activeJob, inspection, displayDocument,
    targetDocument, slots, forceOverwrite, setForceOverwrite, startMutation, documentMutation,
    outlineMutation, rescanOutline, confirmOutline, beginRescan,
    browse, reuseOutline, start, importDocument, recheck, smart, pipelineLanguage, pipelineModel, validConfig: config.success,
  };
}
