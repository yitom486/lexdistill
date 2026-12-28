import { randomBytes } from 'node:crypto';
import { BusinessError } from '@lexdistill/shared';

interface Preview {
  token: string;
  revision: string;
  until: number;
}

/** A short-lived receipt for one preview per learner and language. No learner data is retained here. */
export class CoachPreviews {
  private readonly entries = new Map<string, Preview>();
  constructor(private readonly now: () => number = Date.now) {}

  issue(owner: string, revision: string) {
    const now = this.now();
    for (const [key, preview] of this.entries) if (now >= preview.until) this.entries.delete(key);
    if (this.entries.size >= 128 && !this.entries.has(owner)) {
      throw new BusinessError('E_PREVIEW_BUSY', '当前待确认的预览过多，请稍后重试。', 'VALIDATION');
    }
    const token = randomBytes(32).toString('hex');
    const until = now + 5 * 60_000;
    this.entries.set(owner, { token, revision, until });
    return { token, expiresAt: new Date(until).toISOString() };
  }

  revision(owner: string, token: string) {
    const entry = this.entries.get(owner);
    if (!entry || entry.token !== token || this.now() >= entry.until) {
      throw new BusinessError('E_PREVIEW_EXPIRED', '本次预览已使用、关闭或过期，请重新核对。', 'VALIDATION');
    }
    return entry.revision;
  }

  take(owner: string, token: string) {
    const revision = this.revision(owner, token);
    this.entries.delete(owner);
    return revision;
  }

  revoke(owner: string, token: string) {
    const entry = this.entries.get(owner);
    return entry?.token === token && this.entries.delete(owner);
  }
}
