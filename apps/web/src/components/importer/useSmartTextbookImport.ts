import { useLayoutEffect, useRef } from 'react';
import type { SmartOutline } from '@lexdistill/document-model';
import { useExtractTocWithLlmMutation } from '../../queries/textbook-pipeline.js';
import { usePipelineJobStore } from '../../stores/usePipelineJobStore.js';
import { useTocModel } from '../toc/useTocModel.js';

interface SmartImportInput {
  userId: string;
  path: string;
  traceId: string;
  language: string;
  enabled: boolean;
  onReady: (result: Extract<SmartOutline, { kind: 'ready' }>) => void;
  onReview: () => void;
  onError: (message: string | null) => void;
}

export function useSmartTextbookImport(input: SmartImportInput) {
  const toc = useTocModel();
  const { mutate, reset, data, isPending } = useExtractTocWithLlmMutation(input.userId);
  const request = useRef<AbortController | null>(null);
  const { path, traceId, language } = input;
  useLayoutEffect(() => {
    reset();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [path, language, input.userId, reset]);

  const start = () => {
    if (request.current || !input.enabled || !path) return;
    const controller = new AbortController();
    request.current = controller;
    input.onError(null);
    mutate({
      filePath: path, traceId, language, smart: true, signal: controller.signal,
      runtimeId: toc.effectiveRuntimeId,
      ...(toc.tocReviewModel ? { model: toc.tocReviewModel } : {}),
      ...(toc.tocReviewEffort ? { effort: toc.tocReviewEffort } : {}),
    }, {
      onSuccess: result => {
        if (controller.signal.aborted || request.current !== controller) return;
        if (usePipelineJobStore.getState().activeJob?.status === 'running') {
          input.onError('已有教材正在整理，请等待当前任务结束。');
        } else if (result.smart?.kind === 'ready') {
          input.onReady(result.smart);
        } else {
          input.onReview();
        }
      },
      onError: error => {
        if (!controller.signal.aborted) input.onError(error.message);
      },
      onSettled: () => { if (request.current === controller) request.current = null; },
    });
  };
  const cancel = () => {
    request.current?.abort();
    request.current = null;
    reset();
  };
  return { start, cancel, model: toc.tocReviewModel, pending: isPending, enabled: input.enabled, draft: data?.smart?.kind === 'ready' ? undefined : data };
}
