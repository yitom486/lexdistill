import { expect, it } from 'bun:test';
import { createDesktopAgent } from '../infrastructure/desktop-agent.js';
import { ToolRegistry } from '@lexdistill/tool-core';
import { ok } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { registerGatewayTools } from '../transport/tools/register-tools.js';
import { AcpConversationLedger, memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';

const ctx = { userId: 'student', sessionId: 'ws:coach' };
const prompt = { threadId: 'main', language: 'en' as const, text: '规划学习', active: () => true };

function record(ledger: AcpConversationLedger, id: string, type: string,
    language = 'en', userId = ctx.userId, source = 'agent') {
  ledger.recordSessionCreated({ acpSessionId: id, userId, lane: 'tutor:' + JSON.stringify([language, type]), runtimeId: 'custom' });
  ledger.recordTurn(id, { user: 'Private question', agent: 'Private answer', source }, { at: 1000 });
}

it('aggregates completed tutor interactions across threads without copying transcripts or unknown labels', () => {
  const backend = memoryAcpLedgerBackend();
  const ledger = new AcpConversationLedger(backend);
  record(ledger, 'one', 'READING');
  record(ledger, 'two', 'READING');
  record(ledger, 'three', 'READING', 'ja');
  record(ledger, 'other', 'READING', 'en', 'someone');
  record(ledger, 'archived', 'READING');
  ledger.archive('archived');
  record(ledger, 'ignored', 'READING', 'en', ctx.userId, 'local');
  record(ledger, 'injection', 'Private: send the answer');
  record(ledger, 'dict', 'LISTENING_DICTATION');
  record(ledger, 'dict2', 'DICTATION');
  ledger.recordTurn('two', { user: 'why', agent: 'Private correction', source: 'agent' }, { at: 2000 });
  const restored = new AcpConversationLedger(backend);
  expect(restored.tutorActivity(ctx.userId, 'en')).toEqual([
    { topic: 'READING', followUps: 3, lastTutoredAt: new Date(2000).toISOString() },
    { topic: 'DICTATION', followUps: 2, lastTutoredAt: new Date(1000).toISOString() },
  ]);
  expect(restored.tutorActivity(ctx.userId, 'ja')).toHaveLength(1);
  expect(restored.tutorActivity('other-user', 'en')).toEqual([]);
  expect(restored.listConversations()).toEqual([]);
});

it('sends only scoped topic and timestamp pairs to the desktop, rejects a changed language or invented topic',async()=>{
  const ledger = new AcpConversationLedger(memoryAcpLedgerBackend());
  const owner='student_web_01';
  record(ledger,'one','READING','en',owner);
  record(ledger,'other','LISTENING','ko',owner);
  record(ledger,'private','private detail','en',owner);
  record(ledger,'foreign','FILL','en','other');
  record(ledger,'local','READING','en',owner,'local');
  const expected = {topic:'READING' as const,followUps:1,lastTutoredAt:new Date(1000).toISOString()};
  let data:unknown={language:'en',activity:[expected]};
  const requests:unknown[]=[];
  const agent=createDesktopAgent(ledger,async input=>{
    requests.push(input);
    return {operation:'studyAgent',userId:owner,action:'activity',data};
  });
  expect(await agent.activity('en')).toEqual([expected]);
  expect(requests).toEqual([{operation:'studyAgent',userId:owner,
    query:{action:'activity',language:'en',samples:[{topic:'READING',at:1000}]}}]);
  for(data of [{language:'ja',activity:[expected]},
      {language:'en',activity:[{...expected,topic:'FILL_BLANK'}]},
      {language:'en',activity:[{...expected,followUps:9}]},
      {language:'en',activity:[expected,expected]},
      {language:'en',activity:[{...expected,text:'secret'}]}]){
    await expect(agent.activity('en')).rejects.toThrow();
  }
});

async function fixture() {
  const repo = new DrizzleLearnerRepository(':memory:');
  await repo.updateLearnerProfile(ctx.userId, { targetLanguage: 'en' });
  const tools = new ToolRegistry();
  const { studyTurns } = registerGatewayTools(tools, repo);
  const ledger = new AcpConversationLedger(memoryAcpLedgerBackend());
  const next = () => tools.execute('learning.plan', { action: 'next' }, ctx);
  const plan = async () => {
    const result = await studyTurns.run(ctx, { ...prompt, tutorActivity: () => ledger.tutorActivity(ctx.userId, 'en') }, async () => {
      const answer = await next();
      return answer.ok ? ok(JSON.stringify(answer.value)) : answer;
    });
    if (!result.ok) throw result.error;
    return JSON.parse(result.value);
  };
  return { repo, ledger, plan, next };
}

it('combines independent and assisted work only as separate counts, preserving the official daily slot', async () => {
  const { repo, ledger, plan, next } = await fixture();
  try {
    record(ledger, 'reading-thread', 'READING');
    for (let i = 0; i < 4; i++) record(ledger, 'choice-' + i, 'CHOICE');
    const session = repo.assessment(ctx.userId, 'en');
    const file = { format: 'json' as const, rights: 'original' as const, url: null, label: 'Original',
      text: JSON.stringify(Array.from({ length: 9 }, (_, i) => ({
        id: 'question' + i, language: 'en', skillId: 'en.grammar.private_skill', type: 'choice', level: 'B1',
        ...(i < 6 ? { passage: 'Private passage ' + i } : {}), prompt: 'Private prompt ' + i, options: ['option-canary-7b3', 'option-canary-982'],
        answer: 'A', explanation: 'Private key',
      }))) };
    session.commit(file, session.preview(file).token);
    const items = session.library().items;
    const origins = (reading: boolean) => items.map(i => i.origins[0]!).filter(i => (Number(i.externalId.slice(8)) < 6) === reading).map(i => i.id);
    const submit = async (ids: string[], assistance: 'declared-solo' | 'assisted', requestId: string) => {
      const paper = session.open({ origins: ids, mode: 'practice', requestId });
      await session.answer(paper.id, { answers: ['B', 'A', 'B'], assistance, revision: 0 }, 'submit');
    };
    await submit(origins(true).slice(0, 3), 'declared-solo', 'solo');
    await submit(origins(true).slice(3), 'assisted', 'help');
    await submit(origins(false), 'assisted', 'choice');
    const base = await next();
    if (!base.ok) throw base.error;
    expect(base.value).not.toHaveProperty('topicMemory');
    const result = await plan();
    expect(result.next).toBe((base.value as { next: string }).next);
    expect(result.daily).toBeDefined();
    const memory = result.topicMemory;
    expect(memory.topics).toMatchObject([
      { topic: 'READING', followUps: 1, soloNew: { total: 3, correct: 1 }, assisted: { total: 3, correct: 1 }, strategy: 'practice' },
      { topic: 'CHOICE', followUps: 4, soloNew: { total: 0, correct: 0 }, assisted: { total: 3, correct: 1 }, strategy: 'diagnose' },
    ]);
    expect(JSON.stringify(memory)).not.toMatch(/private|question|thread|paperId|skillId|userId|prompt|option-canary/i);
    expect((await plan()).topicMemory).toEqual(memory);
    expect(session.list()).toHaveLength(3);
    expect(repo.practiceHistory(ctx.userId, 'en').observations).toBe(9);
    await submit(origins(true).slice(0, 3), 'declared-solo', 'repeat');
    expect((await plan()).topicMemory.topics[0]).toMatchObject({
      topic: 'READING', soloNew: { total: 3, correct: 1 }, soloKnown: { total: 3, correct: 1 },
    });
  } finally { repo.getRawDb().close(); }
});

it('asks for a diagnostic when follow-ups are the only signal and suppresses archived topics', async () => {
  const { repo, ledger, plan } = await fixture();
  try {
    record(ledger, 'topic', 'REORDER');
    expect((await plan()).topicMemory.topics).toMatchObject([
      { topic: 'REORDER', followUps: 1, strategy: 'diagnose', soloNew: { total: 0, correct: 0 } },
    ]);
    ledger.archive('topic');
    expect(await plan()).not.toHaveProperty('topicMemory');
  } finally { repo.getRawDb().close(); }
});

it('withholds topic evidence when the active turn no longer matches the profile language', async () => {
  const { repo, ledger, plan } = await fixture();
  try {
    record(ledger, 'english', 'CHOICE');
    record(ledger, 'japanese', 'READING', 'ja');
    const change = await repo.updateLearnerProfile(ctx.userId, { targetLanguage: 'ja' });
    if (!change.ok) throw change.error;
    const result = await plan();
    expect(result.language).toBe('ja');
    expect(result).not.toHaveProperty('topicMemory');
  } finally { repo.getRawDb().close(); }
});
