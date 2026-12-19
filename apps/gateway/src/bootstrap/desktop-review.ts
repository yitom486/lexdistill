import { z } from 'zod';
import { FlashcardSchema } from '@lexdistill/protocol';
import { BusinessError, err, ok } from '@lexdistill/shared';
import type { NativeReview } from '../infrastructure/repositories/review.js';

const reply = z.union([
  z.object({ id: z.string(), state: FlashcardSchema.shape.fsrs }),
  z.object({ id: z.string(), error: z.enum(['stale', 'missing', 'invalid', 'database']) }),
]);
type Reply = z.infer<typeof reply>;
const channels = /^([a-f0-9]{32})$/;
const unavailable = () => err(new BusinessError('E_REVIEW_COMMIT',
  '无法确认本次评分，请刷新卡片后检查复习记录。', 'DATABASE', false));

// One connection per desktop launch. Never retry an uncertain write through the TS writer.
export function desktopReviewPipe(key: string, write: (line: string) => void) {
  if (!channels.test(key)) throw new Error('桌面复习通道配置无效');
  let closed = false;
  const pending = new Map<string, (message?: Reply) => void>();
  const grade: NativeReview = async input => {
    if (closed || pending.size >= 4) return unavailable();
    const id = crypto.randomUUID();
    const frame = '\n@review ' + key + ' ' + JSON.stringify({ id, expires: Date.now() + 4000, input }) + '\n';
    if (Buffer.byteLength(frame) > 8192) return unavailable();
    const message = await new Promise<Reply | undefined>(resolve => {
      const finish = (value?: Reply) => {
        pending.delete(id);
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(finish, 5000);
      pending.set(id, finish);
      try { write(frame); } catch { finish(); }
    });
    if (!message) return unavailable();
    if ('state' in message) return ok(message.state);
    switch (message.error) {
      case 'stale': return err(new BusinessError('E_STALE_REVIEW', '卡片已变化，请刷新后再评分。', 'LEARNER_STATE'));
      case 'missing': return err(new BusinessError('E_NOT_FOUND', '未找到当前用户的卡片。', 'LEARNER_STATE'));
      case 'invalid': return err(new BusinessError('E_INVALID_INPUT', '卡片状态异常，请刷新后检查。', 'VALIDATION'));
      case 'database': return unavailable();
    }
  };
  return {
    grade,
    receive(line: string) {
      if (!line.startsWith('@review ')) return;
      let raw: unknown;
      try { raw = JSON.parse(line.slice(8)); } catch { return; }
      const result = reply.safeParse(raw);
      if (result.success) pending.get(result.data.id)?.(result.data);
    },
    close() {
      closed = true;
      for (const finish of pending.values()) finish();
    },
  };
}
