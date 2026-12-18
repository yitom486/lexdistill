import {expect, it} from 'bun:test';
import {AcpAgentSession} from '@lexdistill/agent-runtime';
import {WsEventTypes, type WsEnvelope} from '@lexdistill/protocol';
import {GatewayServer} from '../runtime/gateway-runtime.js';
import {memoryAcpLedgerBackend} from '../runtime/acp-history/acp-conversation-ledger.js';
import {DrizzleLearnerRepository} from '../infrastructure/drizzle-learner-repository.js';

it('routes only explicit coach controls through the live handle and reconciles acknowledged history changes', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const server = new GatewayServer(repo, undefined, memoryAcpLedgerBackend());
  const userId='user';
  const owner=server.sessionManager.createSession(userId,'ja','UNKNOWN');
  if(!owner.ok) throw owner.error;
  const sessionId=owner.value.id;
  const calls:string[]=[];
  const result=(value:unknown)=>({ok:true as const,value});
  const handle={
    sessionId:'parent', controls:{compact:'plain',fork:'tip',rewind:'conversation',steering:'queue'},
    availableCommands:[{name:'review'}], modes:{availableModes:[{id:'plan'}]},
    async prompt(){ throw new Error('no prompt expected'); },
    async setConfigOption(){return result(null);},
    async compact(){calls.push('compact');return result(null);},
    async setMode(value:string){calls.push(value);return result(null);},
    async rewind(params:{numTurns:number}){calls.push('rewind:'+params.numTurns);return result(null);},
    async fork(){return result({sessionId:'child',async close(){calls.push('close child');return result(null);}});},
    setTrustedMcpTools(rules:unknown[]){calls.push('trust:'+rules.length);return result(null);},
  };
  const session=new AcpAgentSession(sessionId+':coach',handle.sessionId,handle,[],'on-request');
  server.sessionManager.attachAgentSession(sessionId,session,'coach');
  server.acpLedger.recordSessionCreated({acpSessionId:'parent',userId,lane:'coach',runtimeId:'codex-native'});
  server.acpLedger.recordTurn('parent',{user:'A',agent:'first'});
  server.acpLedger.recordTurn('parent',{user:'B',agent:'second'});
  const send=(text:string,threadId='parent',user=userId)=>server.handleClientMessage({
    version:'1.0',id:'control-'+text,sessionId,timestamp:Date.now(),type:WsEventTypes.CLIENT_TURN_SEND,
    payload:{userId:user,input:text,intent:'FREE_COACH',agentOptions:{threadId,lane:'coach'}}
  } as WsEnvelope);
  try {
    expect(await send('/agent')).toMatchObject({ok:true,value:{payload:{finalOutput:expect.stringContaining('/review')}}});
    for (const command of ['mode admin','compact focus','trust tool','rewind 1','rewind 3 confirm','fork foreign']) {
      expect((await send('/agent '+command)).ok).toBe(false);
    }
    expect((await send('/agent compact','parent','other')).ok).toBe(false);
    expect((await send('/agent compact','unknown')).ok).toBe(false);
    expect(calls).toEqual([]);
    expect((await send('/agent mode plan')).ok).toBe(true);
    expect((await send('/agent compact')).ok).toBe(true);
    expect((await send('/agent untrust')).ok).toBe(true);
    expect(await send('/agent fork')).toMatchObject({ok:true,value:{payload:{threadId:'child'}}});
    expect(server.acpLedger.owns('child',userId,'coach','codex-native')).toBe(true);
    expect((await send('/agent rewind 1 confirm','child')).ok).toBe(false);
    handle.controls.rewind='files';
    expect((await send('/agent rewind 1 confirm')).ok).toBe(false);
    handle.controls.rewind='conversation';
    expect(await send('/agent rewind 1 confirm')).toMatchObject({ok:true,value:{payload:{restoredItems:[{text:'A'},{text:'first'}]}}});
    expect(server.acpLedger.getTranscriptItems('child')).toHaveLength(4);
    expect(calls).toEqual(['plan','compact','trust:0','close child','rewind:1']);
  } finally {
    repo.getRawDb().close();
  }
});

it('keeps approvals intact on an expired queue request and ignores a blank approval option', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const server = new GatewayServer(repo, undefined, memoryAcpLedgerBackend());
  const owner = server.sessionManager.createSession('user', 'ja', 'UNKNOWN');
  if (!owner.ok) throw owner.error;
  const sessionId = owner.value.id;
  const changes: string[] = [];
  const success = (value: string) => ({ ok: true as const, value });
  const handle = {
    sessionId: 'queue-thread', controls: {},
    async prompt(message: string) { return success(message); },
    async setConfigOption() { return success('ok'); },
    setTrustedMcpTools() { changes.push('trust'); return success('ok'); },
    setPermissionMode(mode: string) { changes.push(mode); return success('ok'); },
  };
  const session = new AcpAgentSession(sessionId + ':coach', handle.sessionId, handle, [], 'on-request');
  server.sessionManager.attachAgentSession(sessionId, session, 'coach');
  server.acpLedger.recordSessionCreated({ acpSessionId: handle.sessionId, userId: 'user', lane: 'coach', runtimeId: 'codex-native' });
  const queue = (approvalPolicy: string, queuedSubmissionId: string) => server.handleClientMessage({
    version: '1.0', id: crypto.randomUUID(), sessionId, timestamp: Date.now(), type: WsEventTypes.CLIENT_QUEUE_START,
    payload: { lane: 'coach', approvalPolicy, queuedSubmissionId },
  });
  try {
    const item = server.acpLedger.queueAdd(handle.sessionId, 'hello');
    expect(await queue('never', 'expired')).toMatchObject({ value: { payload: {
      status: 'FAILED', failure: { code: 'E_QUEUE_EMPTY' }, queueRemaining: 1,
    } } });
    expect(changes).toEqual([]);
    expect(await queue('', item.id)).toMatchObject({ value: { payload: { status: 'COMPLETED', queueRemaining: 0 } } });
    expect(changes).toEqual([]);
    const next = server.acpLedger.queueAdd(handle.sessionId, 'again');
    expect(await queue(' session ', next.id)).toMatchObject({ value: { payload: { status: 'COMPLETED' } } });
    expect(changes).toEqual(['trust', 'session']);
    expect(server.acpLedger.getTranscriptItems(handle.sessionId)).toHaveLength(4);
  } finally {
    repo.getRawDb().close();
  }
});
