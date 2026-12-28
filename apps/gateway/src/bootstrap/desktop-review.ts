import { z } from 'zod';
import { FlashcardSchema } from '@lexdistill/protocol';
import { BusinessError, err, ok } from '@lexdistill/shared';
import type { NativeReview } from '../infrastructure/repositories/review.js';
import type { NativeChapter } from '../infrastructure/repositories/library.js';
import { createNativeCheckpoints, type CheckpointRequest } from '../infrastructure/desktop-checkpoints.js';
import { createDesktopAgent, type AgentRequest } from '../infrastructure/desktop-agent.js';
import { createDesktopDictionary, type DictionaryRequest } from '../infrastructure/desktop-dictionary.js';
import { createDesktopCards, type CardRequest } from '../infrastructure/desktop-cards.js';
import { createStudyBridge, type StudyRequest } from '../infrastructure/desktop-study-plan.js';
import { createNativeTextbooks, type TextbookRequest } from '../infrastructure/desktop-textbooks.js';
import { createNativeLesson, type LessonRequest } from '../infrastructure/desktop-lesson.js';

const reply = z.union([
  z.object({ id: z.string(), study: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ id: z.string(), textbook: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ id: z.string(), lesson: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ id: z.string(), checkpoint: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ id: z.string(), state: FlashcardSchema.shape.fsrs }).strict(),
  z.object({ id: z.string(), chapter: z.enum(['pending', 'settled', 'abandoned']) }).strict(),
  z.object({ id: z.string(), error: z.enum(['stale', 'missing', 'invalid', 'database']) }).strict(),
]);
type Reply = z.infer<typeof reply>;
const largeStudies = new Set<string>([
  'studyRecord', 'studyAssess', 'studyCurriculum', 'studyAgent', 'studyGrading',
  'studyGenerationTasks', 'studyImportJobs', 'studyDirectory', 'studyPrinted', 'studyCards',
]);
const channels = /^([a-f0-9]{32})$/;
const unavailable = () => err(new BusinessError('E_REVIEW_COMMIT',
  '无法确认本次评分，请刷新卡片后检查复习记录。', 'DATABASE', false));

const chapterUnavailable = () => err(new BusinessError('E_CHAPTER_WRITE',
  '无法确认章节请求状态，请先重新核对待确认章节。', 'DATABASE', false));

// One connection per desktop launch. Never retry an uncertain write through the TS writer.
export function desktopReviewPipe(key: string, write: (line: string) => void) {
  if (!channels.test(key)) throw new Error('桌面复习通道配置无效');
  let closed = false;
  const pending = new Map<string, (message?: Reply) => void>();
  // Keep the four existing review slots available even with a full 16-worker import.
  const limit = { study: 4, review: 4, chapter: 16, lesson: 16, textbook: 16, checkpoint: 2 };
  const inFlight = { study: 0, review: 0, chapter: 0, lesson: 0, textbook: 0, checkpoint: 0 };
  function send(kind: keyof typeof inFlight, input: Parameters<NativeReview>[0] | Parameters<NativeChapter>[0] | CheckpointRequest | LessonRequest | TextbookRequest | StudyRequest | CardRequest | DictionaryRequest | AgentRequest) {
    if (closed || inFlight[kind] >= limit[kind]) return;
    const id = crypto.randomUUID();
    const frame = '\n@review ' + key + ' ' + JSON.stringify({ id, expires: Date.now() + 4000, input }) + '\n';
    const large = kind === 'checkpoint' || kind === 'lesson' || ('operation' in input && (
      input.operation === 'studyDictionary'
        ? input.query.action === 'saveLearning' || input.query.action === 'reading'
        : largeStudies.has(input.operation)
    ));
    if (Buffer.byteLength(frame) > (large ? 2 * 1024 * 1024 : 8192)) return;
    inFlight[kind]++;
    return new Promise<Reply | undefined>(resolve => {
      const finish = (value?: Reply) => {
        if (!pending.delete(id)) return;
        inFlight[kind]--;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(finish, 5000);
      pending.set(id, finish);
      try { write(frame); } catch { finish(); }
    });
  }
  const chapter: NativeChapter = async input => {
    const message = await send('chapter', input);
    if (!message || 'lesson' in message || 'checkpoint' in message || 'textbook' in message || 'study' in message || 'state' in message) return chapterUnavailable();
    if ('chapter' in message) return message.chapter === input.change.state ? ok(undefined) : chapterUnavailable();
    switch (message.error) {
      case 'stale': return err(new BusinessError('E_CHAPTER_STALE', '章节请求已失效或已达到重试上限，请重新核对。', 'AGENT_RUNTIME'));
      case 'missing': return err(new BusinessError('E_NOT_FOUND', '未找到当前用户的教材。', 'LEARNER_STATE'));
      case 'invalid': return err(new BusinessError('E_INVALID_INPUT', '章节请求无效，请重新核对。', 'VALIDATION'));
      case 'database': return chapterUnavailable();
    }
  };
  const grade: NativeReview = async input => {
    const message = await send('review', input);
    if (!message || 'lesson' in message || 'checkpoint' in message || 'textbook' in message || 'study' in message || 'chapter' in message) return unavailable();
    if ('state' in message) return ok(message.state);
    switch (message.error) {
      case 'stale': return err(new BusinessError('E_STALE_REVIEW', '卡片已变化，请刷新后再评分。', 'LEARNER_STATE'));
      case 'missing': return err(new BusinessError('E_NOT_FOUND', '未找到当前用户的卡片。', 'LEARNER_STATE'));
      case 'invalid': return err(new BusinessError('E_INVALID_INPUT', '卡片状态异常，请刷新后检查。', 'VALIDATION'));
      case 'database': return unavailable();
    }
  };
  async function sendStudy(request: CardRequest | DictionaryRequest | AgentRequest | StudyRequest) {
    const pending = send('study', request);
    if (!pending) return { error: 'not_sent' };
    const message = await pending;
    if (message && 'study' in message) return message.study;
    if (message && 'error' in message) return { error: message.error };
    return undefined;
  }
  return {
    grade, chapter,
    agent:(ledger:Parameters<typeof createDesktopAgent>[0])=>createDesktopAgent(ledger,sendStudy),
    cards: createDesktopCards(sendStudy),
    dictionary: createDesktopDictionary(sendStudy),
    study: createStudyBridge(async request => {
      const message = await send('study', request);
      if (message && 'study' in message) return message.study;
      if (message && 'error' in message) return { error: message.error };
      return undefined;
    }),
    textbooks: createNativeTextbooks(async request => {
      const message = await send('textbook', request);
      if (message && 'textbook' in message) return message.textbook;
      if (message && 'error' in message) return { error: message.error };
      return undefined;
    }),
    lesson: createNativeLesson(async request => {
      const pending = send('lesson', request);
      if (!pending) return { error: 'E_LESSON_NOT_SENT' };
      const message = await pending;
      if (message && 'lesson' in message) return message.lesson;
      if (message && 'error' in message) return { error: message.error };
      return undefined;
    }),
    checkpoints: createNativeCheckpoints(async request => {
      const message = await send('checkpoint', request);
      if (message && 'checkpoint' in message) return message.checkpoint;
      if (message && 'error' in message) return { error: message.error };
      return undefined;
    }),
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
