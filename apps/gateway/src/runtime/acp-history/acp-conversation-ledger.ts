import { tutorTopic, type TargetLanguageCode, type TutorActivity, type TutorTopic } from '@lexdistill/protocol';
import { normalizeAgentRuntimeId } from '../router/runtime-catalog.js';
import { openSync, closeSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BusinessError } from '@lexdistill/shared';
import { getDefaultAgentDataDir } from '@yitom/acp-client/internal';

/**
 * ACP 会话台账（网关自有；历史/排队走 acp-client 的那一半拼图）。
 *
 * - ACP 协议没有“列出会话”：能拉回 transcript（session/load 回放）但给不出 id 列表，
 *   id 索引只能由网关在建会话/回合完成时记录。本模块就是这份索引＋transcript＋队列。
 * - MCP 工具注入不需要这里操心：SDK 在 session/new|resume|load 全程携带 mcpServers，
 *   网关 `AcpAdapter` 经 `SessionToolBridge` 配发，会话 close 即 revoke。
 * - 持久化：单 JSON 文件（索引＋transcript 上限裁剪），IO 全程 try/catch fail-open；
 *   队列是瞬态（重启丢失，开机即空，如实行为不伪装）。
 */

export interface AcpConversationTurn {
  role: 'user' | 'assistant';
  text: string;
  at: number;
  source?: string;
}

/** 会话身份版本：首轮前置导师身份；老会话首次命中即补一次（见 ensureIdentityApplied）。 */
export const ACP_IDENTITY_VERSION = 1;

export interface AcpConversation {
  acpSessionId: string;
  userId: string;
  lane: string;
  language?: TargetLanguageCode;
  runtimeId: string;
  title: string;
  preview: string;
  model?: string;
  effort?: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  /** 已前置身份的版本（缺席=0，老会话迁移时补一次）。 */
  identityV?: number;
  turns: AcpConversationTurn[];
}

export interface AcpQueuedMessage {
  id: string;
  message: string;
  createdAt: number;
}

export interface AcpLedgerData {
  version: 1;
  conversations: AcpConversation[];
}

export interface AcpLedgerBackend {
  load(): AcpLedgerData | null;
  save(data: AcpLedgerData, required?:boolean): void;
}

const MAX_CONVERSATIONS = 100;
const MAX_TURNS_PER_CONVERSATION = 100;
const MAX_TEXT_CHARS = 4000;
const MAX_QUEUE_PER_THREAD = 20;

function clipText(text: string,limit=MAX_TEXT_CHARS): string {
  const clean=String(text??'').toWellFormed();
  if(clean.length<=limit)return clean;
  const last=clean.charCodeAt(limit-1);
  const end=last>=0xd800 && last<=0xdbff?limit-1:limit;
  return clean.slice(0,end)+'…';
}

function transcriptEntry({ role, text, at }: AcpConversationTurn) {
  // Older sessions may lack a valid turn time. Never stamp a replay as newly sent.
  const dated = Number.isSafeInteger(at) && at > 0 && at <= 8_640_000_000_000_000;
  return { role, text: clipText(text), ...(dated ? { createdAt: at } : {}) };
}

function previewOf(userText: string, agentText: string): string {
  const base = agentText.trim() || userText.trim();
  const flat = base.replace(/\s+/g, ' ');
  return clipText(flat,120);
}

/** 默认文件后端：随应用数据目录走，路径可用 env 覆盖（测试/排障）。 */
export function defaultAcpLedgerBackend(): AcpLedgerBackend {
  const defaultPath = join(getDefaultAgentDataDir(), 'lexdistill-acp-conversations.json');
  const legacyPath = join(getDefaultAgentDataDir(), 'lingua-acp-conversations.json');
  const filePath =
    process.env.LEXDISTILL_ACP_LEDGER_PATH?.trim() ||
    process.env.LINGUA_ACP_LEDGER_PATH?.trim() ||
    defaultPath;
  let warned = false;
  const warnOnce = (error: unknown) => {
    if (warned) return;
    warned = true;
    console.warn(`[acp-ledger] 持久化不可用（仅内存，保持服务）: ${error instanceof Error ? error.message : String(error)}`);
  };
  return {
    load(): AcpLedgerData | null {
      try {
        let target = filePath;
        if (filePath === defaultPath && !existsSync(defaultPath) && existsSync(legacyPath)) {
          target = legacyPath;
        }
        const raw = readFileSync(target, 'utf8');
        const parsed = JSON.parse(raw) as Partial<AcpLedgerData>;
        if (parsed?.version !== 1 || !Array.isArray(parsed.conversations)) return null;
        return { version: 1, conversations: parsed.conversations };
      } catch {
        return null;
      }
    },
    save(data: AcpLedgerData,required=false): void {
      const tmp=filePath+'.'+crypto.randomUUID()+'.tmp';
      let created = false;
      try {
        mkdirSync(dirname(filePath), { recursive: true });
        const fd = openSync(tmp, 'wx', 0o600);
        created = true;
        try {
          writeFileSync(fd, JSON.stringify(data), 'utf8');
        } finally {
          closeSync(fd);
        }
        renameSync(tmp,filePath);
      } catch (error) {
        if (created) {
          try { unlinkSync(tmp); } catch { /* already cleaned up */ }
        }
        warnOnce(error);
        if(required)throw new BusinessError('E_AGENT_HISTORY_WRITE','无法保存会话变更，请检查本机存储。','DATABASE');
      }
    },
  };
}

/** 纯内存后端（单测/禁用持久化）。 */
export function memoryAcpLedgerBackend(seed?: AcpLedgerData | null): AcpLedgerBackend {
  let stored: AcpLedgerData | null = seed ?? null;
  return {
    load: () => stored,
    save: (data) => {
      stored = data;
    },
  };
}

let queueSeq = 0;

export class AcpConversationLedger {
  private readonly conversations = new Map<string, AcpConversation>();
  private readonly queues = new Map<string, AcpQueuedMessage[]>();
  private readonly backend: AcpLedgerBackend;
  private loaded = false;

  constructor(backend?: AcpLedgerBackend) {
    this.backend = backend ?? defaultAcpLedgerBackend();
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const data = this.backend.load();
    if (!data) return;
    for (const conversation of data.conversations) {
      if (conversation?.acpSessionId) {
        this.conversations.set(conversation.acpSessionId, {
          ...conversation,
          turns: Array.isArray(conversation.turns) ? conversation.turns : [],
        });
      }
    }
  }

  private persist(): void {
    this.backend.save({ version: 1, conversations: [...this.conversations.values()] });
  }

  private prune(): void {
    if (this.conversations.size <= MAX_CONVERSATIONS) return;
    const ordered = [...this.conversations.values()].sort((a, b) => a.updatedAt - b.updatedAt);
    for (const victim of ordered.slice(0, this.conversations.size - MAX_CONVERSATIONS)) {
      this.conversations.delete(victim.acpSessionId);
      this.queues.delete(victim.acpSessionId);
    }
  }

  /** Only the fields used to check a live or requested thread. */
  public binding(threadId: string) {
    this.ensureLoaded();
    const row=this.conversations.get(threadId);
    if(!row)return;
    return {id:row.acpSessionId,userId:row.userId,lane:row.lane,archived:row.archived,
      runtimeId:normalizeAgentRuntimeId(row.runtimeId), language:row.language};
  }

  public owns(threadId: string, userId: string, lane: string, runtimeId: string, language?: TargetLanguageCode): boolean {
    this.ensureLoaded();
    const entry = this.conversations.get(threadId);
    return !!entry && !entry.archived && entry.userId === userId && entry.lane === lane &&
      (!language || !entry.language || entry.language === language) &&
      normalizeAgentRuntimeId(entry.runtimeId) === normalizeAgentRuntimeId(runtimeId);
  }

  /** Only successful replies in retained tutor conversations count as interest.
   * Never read or forward message text, titles, IDs or free-form focus labels. */
  public tutorSamples(userId: string, language: TargetLanguageCode) {
    this.ensureLoaded();
    const samples: Array<{topic:TutorTopic; at:number}> = [];
    for (const entry of this.conversations.values()) {
      if (entry.archived || entry.userId !== userId || (entry.language && entry.language !== language) || typeof entry.lane !== 'string' || !entry.lane.startsWith('tutor:')) continue;
      let key: unknown;
      try { key = JSON.parse(entry.lane.slice(6)); } catch { continue; }
      if (!Array.isArray(key) || key.length !== 2 || key[0] !== language) continue;
      const topic = tutorTopic(key[1] === language + '.vocab' ? 'VOCABULARY' : key[1]);
      if (!topic) continue;
      for (const turn of entry.turns) {
        if (turn?.role !== 'assistant' || turn.source !== 'agent' || !Number.isSafeInteger(turn.at) ||
            turn.at < 0 || turn.at > Date.now()) continue;
        samples.push({topic, at:turn.at});
      }
    }
    return samples;
  }

  public tutorActivity(userId: string, language: TargetLanguageCode): TutorActivity[] {
    const topics = new Map<TutorTopic, TutorActivity>();
    for (const sample of this.tutorSamples(userId, language)) {
      const {topic} = sample;
      const at = new Date(sample.at).toISOString();
      const previous = topics.get(topic);
      topics.set(topic, {topic, followUps: (previous?.followUps ?? 0) + 1,
        lastTutoredAt: previous && previous.lastTutoredAt > at ? previous.lastTutoredAt : at});
    }
    return [...topics.values()].sort((a, b) => b.lastTutoredAt.localeCompare(a.lastTutoredAt) || a.topic.localeCompare(b.topic));
  }

  public isCoachSession(id: string, userId?: string, language?: TargetLanguageCode): boolean {
    this.ensureLoaded();
    const entry=this.conversations.get(id);
    return entry?.lane === 'coach' && !entry.archived && (userId === undefined || entry.userId === userId) &&
      (!language || !entry.language || entry.language === language);
  }

  public coachIndex(userId:string) {
    this.ensureLoaded();
    return [...this.conversations.values()].filter(row=>this.isCoachSession(row.acpSessionId,userId))
      .map(({acpSessionId:id, userId,lane,archived,title,preview,createdAt,updatedAt})=>({
        id,userId,lane,archived,title:clipText(title,512),preview:clipText(preview,121),createdAt,updatedAt,
      }));
  }

  public coachSnapshot(id:string,userId:string){
    if(!this.isCoachSession(id,userId))return;
    const row=this.conversations.get(id)!;
    return {id, userId:row.userId,lane:row.lane,archived:row.archived,updatedAt:row.updatedAt};
  }

  public coachTurns(id:string,userId:string){
    if(!this.isCoachSession(id,userId))return [];
    return this.conversations.get(id)!.turns.slice(-MAX_TURNS_PER_CONVERSATION).map(transcriptEntry);
  }

  private readonly queueListeners=new Set<(sessionId:string,userId:string)=>void>();
  public onQueueChanged(listener:(sessionId:string,userId:string)=>void){
    this.queueListeners.add(listener);
    return ()=>this.queueListeners.delete(listener);
  }
  private changed(id:string){
    const row=this.conversations.get(id);
    if(row?.lane!=='coach')return;
    for(const notify of this.queueListeners){
      try {notify(id,row.userId);} catch { /* A closed socket cannot roll back the queue. */ }
    }
  }

  public has(acpSessionId: string): boolean {
    if (!acpSessionId) return false;
    this.ensureLoaded();
    return this.conversations.has(acpSessionId);
  }

  public recordSessionCreated(input: {
    acpSessionId: string;
    userId: string;
    lane: string;
    language?: TargetLanguageCode;
    runtimeId: string;
    model?: string;
    effort?: string;
  }): boolean {
    if (!input.acpSessionId) return false;
    this.ensureLoaded();
    const now = Date.now();
    const existing = this.conversations.get(input.acpSessionId);
    this.conversations.set(input.acpSessionId, {
      acpSessionId: input.acpSessionId,
      userId: input.userId,
      lane: input.lane,
      ...(input.language ? {language: input.language} : existing?.language ? {language: existing.language} : {}),
      runtimeId: input.runtimeId,
      title: existing?.title || '新的对话',
      preview: existing?.preview || '',
      ...(input.model ? { model: input.model } : existing?.model ? { model: existing.model } : {}),
      ...(input.effort ? { effort: input.effort } : existing?.effort ? { effort: existing.effort } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      archived: existing?.archived ?? false,
      ...(existing?.identityV !== undefined ? { identityV: existing.identityV } : {}),
      turns: existing?.turns ?? [],
    });
    this.prune();
    this.persist();
    return !existing;
  }

  /** The provider has confirmed a tip fork. No queues, permissions or pending operations follow it. */
  public recordCoachFork(parentId: string, id: string): void {
    this.ensureLoaded();
    const source = this.conversations.get(parentId);
    if (!id || !source || source.lane !== 'coach' || this.conversations.has(id)) {
      throw new BusinessError('E_FORK_CONFLICT', '无法确认分支会话。', 'VALIDATION');
    }
    const now = Date.now();
    this.conversations.set(id, { ...source, acpSessionId: id, createdAt: now, updatedAt: now,
      title: '分支 · ' + source.title, archived: false, turns: source.turns.map(item => ({ ...item })) });
    this.prune();
    this.persist();
  }

  public recordCoachRewind(id: string, count: number): void {
    this.ensureLoaded();
    const session = this.conversations.get(id);
    if (!session || session.lane !== 'coach' || !Number.isSafeInteger(count) || count < 1) {
      throw new BusinessError('E_REWIND', '无法确认回退目标。', 'VALIDATION');
    }
    for (let n = count; n > 0 && session.turns.length; n--) {
      while (session.turns.length && session.turns.pop()?.role !== 'user') { /* remove this reply */ }
    }
    if (!session.turns.length) delete session.identityV;
    session.preview = previewOf('', session.turns.at(-1)?.text ?? '');
    session.updatedAt = Date.now();
    this.persist();
  }

  public recordTurn(
    acpSessionId: string,
    turn: { user: string; agent: string; source?: string },
    meta?: { at?: number; applyIdentity?: boolean },
  ): void {
    if (!acpSessionId) return;
    this.ensureLoaded();
    const at = meta?.at ?? Date.now();
    let conversation = this.conversations.get(acpSessionId);
    if (!conversation) {
      conversation = {
        acpSessionId,
        userId: 'unknown',
        lane: 'coach',
        runtimeId: 'unknown',
        title: '新的对话',
        preview: '',
        createdAt: at,
        updatedAt: at,
        archived: false,
        turns: [],
      };
      this.conversations.set(acpSessionId, conversation);
    }
    if (meta?.applyIdentity) conversation.identityV = ACP_IDENTITY_VERSION;
    if (turn.user.trim()) {
      conversation.turns.push({
        role: 'user',
        text: clipText(turn.user),
        at,
        ...(turn.source ? { source: turn.source } : {}),
      });
    }
    if (turn.agent.trim()) {
      conversation.turns.push({
        role: 'assistant',
        text: clipText(turn.agent),
        at,
        ...(turn.source ? { source: turn.source } : {}),
      });
    }
    while (conversation.turns.length > MAX_TURNS_PER_CONVERSATION) {
      conversation.turns.shift();
    }
    if (!conversation.title || conversation.title === '新的对话') {
      const firstUser = conversation.turns.find(item => item.role === 'user');
      if (firstUser) conversation.title = previewOf(firstUser.text, '');
    }
    conversation.preview = previewOf(turn.user, turn.agent) || conversation.preview;
    conversation.updatedAt = at;
    this.prune();
    this.persist();
  }

  /** Check without consuming the marker. Failed or cancelled turns do not install it. */
  public needsIdentity(id: string) {
    this.ensureLoaded();
    return !!id && (this.conversations.get(id)?.identityV ?? 0) < ACP_IDENTITY_VERSION;
  }

  /**
   * 首轮身份门：新会话返回 true；身份版本之前的老会话返回一次 true 并打标；
   * 其余 false。调用方据此决定本轮是否前置导师身份（常驻靠 resume）。
   */
  public ensureIdentityApplied(acpSessionId: string): boolean {
    if (!acpSessionId) return false;
    this.ensureLoaded();
    const conversation = this.conversations.get(acpSessionId);
    if (!conversation) return true;
    if ((conversation.identityV ?? 0) >= ACP_IDENTITY_VERSION) return false;
    conversation.identityV = ACP_IDENTITY_VERSION;
    conversation.updatedAt = Date.now();
    this.persist();
    return true;
  }

  private edit(id:string,patch:Pick<AcpConversation,'title'>|{archived:true}): boolean {
    this.ensureLoaded();
    const current=this.conversations.get(id);
    if (!current || current.archived)return false;
    const next={...current,...patch,updatedAt:Math.max(Date.now(),current.updatedAt+1)};
    // An explicit rename/archive must be durable before changing the live ledger.
    this.backend.save({version:1,conversations:[...this.conversations.values()].map(row=>row===current?next:row)},true);
    this.conversations.set(id,next);
    if(next.archived && this.queues.delete(id))this.changed(id);
    return true;
  }

  public rename(acpSessionId: string, title: string): boolean {
    return !!title.trim() && this.edit(acpSessionId,{title:clipText(title.trim(),512)});
  }

  public archive(acpSessionId: string): boolean {
    return this.edit(acpSessionId,{archived:true});
  }

  /** 历史列表（与旧 threads 同 DTO，前端零改动；归档的不再列出）。
   * 批处理 lane 默认排除（用户历史只看 coach/learning；批调用方传 lane='batch:*'）。 */
  public listConversations(limit = 50, opts?: { lanes?: readonly string[] }): Array<{
    id: string;
    preview: string;
    name: string;
    createdAt: number;
    updatedAt: number;
    ephemeral: boolean;
  }> {
    this.ensureLoaded();
    const lanes = opts?.lanes ?? ['coach', 'learning'];
    return [...this.conversations.values()]
      .filter(item => !item.archived && lanes.includes(item.lane))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.max(0, limit))
      .map(item => ({
        id: item.acpSessionId,
        preview: item.preview,
        name: item.title,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        ephemeral: false,
      }));
  }

  /** transcript（与旧 items 同形状：user_message/assistant_message，复用前端折叠逻辑）。 */
  public getTranscriptItems(acpSessionId: string, limit = 200): Array<{
    turnId: string;
    type: string;
    text: string;
    createdAt?: number;
  }> | null {
    if (!acpSessionId) return null;
    this.ensureLoaded();
    const conversation = this.conversations.get(acpSessionId);
    if (!conversation) return null;
    if (limit <= 0) return [];
    return conversation.turns
      .slice(-limit)
      .map((turn, index) => {
        const { role, ...entry } = transcriptEntry(turn);
        return {
          turnId: `${acpSessionId}:t${index}`,
          type: role === 'user' ? 'user_message' : 'assistant_message',
          ...entry,
        };
      });
  }

  public queueAdd(threadId: string, message: string): AcpQueuedMessage {
    const text = String(message ?? '').trim();
    if (!threadId || !text) {
      throw new BusinessError('E_INVALID_INPUT', '队列消息不能为空', 'VALIDATION');
    }
    this.ensureLoaded();
    const queue = this.queues.get(threadId) ?? [];
    if (queue.length >= MAX_QUEUE_PER_THREAD) {
      throw new BusinessError('E_QUEUE_FULL', '队列已满（20），请先消费再追加', 'VALIDATION');
    }
    const item: AcpQueuedMessage = {
      id: `q_${Date.now()}_${(queueSeq += 1)}`,
      message: clipText(text),
      createdAt: Date.now(),
    };
    queue.push(item);
    this.queues.set(threadId, queue);
    this.changed(threadId);
    return item;
  }

  public queueList(threadId: string, limit = 20): AcpQueuedMessage[] {
    if (!threadId) return [];
    this.ensureLoaded();
    return (this.queues.get(threadId) ?? []).slice(0, Math.max(0, limit));
  }

  public queueCount(threadId: string): number {
    if (!threadId) return 0;
    this.ensureLoaded();
    return this.queues.get(threadId)?.length ?? 0;
  }

  /** Select without consuming while approval is configured. A supplied ID must match exactly. */
  public queuePeek(threadId: string, id?: string): AcpQueuedMessage | null {
    this.ensureLoaded();
    const queue = this.queues.get(threadId);
    return (id === undefined ? queue?.[0] : queue?.find(item => item.id === id)) ?? null;
  }

  public queueConsume(threadId: string, id?: string): AcpQueuedMessage | null {
    const item = this.queuePeek(threadId, id);
    return item && this.queueRemove(threadId, item.id) ? item : null;
  }

  public queueRemove(threadId: string, queuedSubmissionId: string): boolean {
    if (!threadId || !queuedSubmissionId) return false;
    this.ensureLoaded();
    const queue = this.queues.get(threadId) ?? [];
    const index = queue.findIndex(item => item.id === queuedSubmissionId);
    if (index < 0) return false;
    queue.splice(index, 1);
    this.changed(threadId);
    return true;
  }
}
