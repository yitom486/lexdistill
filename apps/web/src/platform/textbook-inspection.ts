import { z } from 'zod';
import { VerifiedTextbookInspectionSchema } from '@lexdistill/protocol';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

export async function localInspectTextbook(filePath: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const requestId = crypto.randomUUID();
  const cancel = () => {
    void invokeLocal('local_cancel_textbook_inspection', { requestId }).catch(() => {
      // The original invocation owns cleanup and has its own read deadline.
    });
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const raw = await invokeLocal('local_inspect_textbook', { requestId, filePath });
    signal?.throwIfAborted();
    const receipt = z.object({
      userId: z.literal(DEFAULT_USER_ID), requestId: z.literal(requestId),
      data: VerifiedTextbookInspectionSchema,
    }).strict().safeParse(raw);
    if (!receipt.success) {
      throw new Error('教材检测结果与当前请求或章节统计不符，请重新检测。');
    }
    return { data: receipt.data.data, inspectionId: requestId };
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
