import {it,expect} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AcpClient, DEFAULT_RUNTIME_REGISTRY} from '@yitom/acp-client';
import {AcpAdapter} from '@lexdistill/agent-runtime';
import {WsEventTypes, type WsEnvelope} from '@lexdistill/protocol';
import {acpCallbacks} from '../infrastructure/acp/acp-adapter-pool.js';
import {GatewayServer} from '../runtime/gateway-runtime.js';
import {memoryAcpLedgerBackend} from '../runtime/acp-history/acp-conversation-ledger.js';
import {DrizzleLearnerRepository} from '../infrastructure/drizzle-learner-repository.js';

// Real SDK and TurnForge package, deterministic Pi RPC peer, no credentials or model.
it('correlates Pi steering to the active gateway turn across the released packages', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(),'lex-control-'));
  const repo = new DrizzleLearnerRepository(':memory:');
  const script = `
    const write = frame => console.log(JSON.stringify(frame));
    const delta = text => write({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:text}});
    for await (const line of require('node:readline').createInterface({input:process.stdin})) {
      const {type,id,message}=JSON.parse(line);
      write({type:'response', command:type,id,success:true,data:type==='get_state'?{sessionId:'test-pi'}:{}});
      if (type==='prompt') delta('opened');
      if (type==='steer') {delta(message);write({type:'agent_end'});}
    }
  `;
  const adapter = new AcpAdapter({
    buildMcpServers: () => [],
    createClient: callbacks => new AcpClient({
      workspaceRoot, callbacks:acpCallbacks(callbacks,'pi-native'), promptMaxDurationMs:5000,
      runtime:{...DEFAULT_RUNTIME_REGISTRY.get('pi-native')!, spawn:{
        resolveCommand:()=>({command:process.execPath,args:['-e',script]}),
      }},
    }),
  });
  const server = new GatewayServer(repo, adapter, memoryAcpLedgerBackend());
  try {
    const owner = server.sessionManager.createSession('user','en','UNKNOWN');
    if (!owner.ok) throw owner.error;
    const send = (id:string,type:WsEnvelope['type'],payload:unknown, emit?:(event:WsEnvelope)=>void) =>
      server.handleClientMessage({version:'1.0',id,sessionId:owner.value.id,type,payload,timestamp:Date.now()},emit);
    const steer = (turnId:string)=>send('extra',WsEventTypes.CLIENT_TURN_STEER,{lane:'coach',turnId,input:'focus'});
    let ack: Promise<unknown> | undefined;
    const result = await send('live',WsEventTypes.CLIENT_TURN_SEND,{input:'start',intent:'FREE_COACH'}, event=>{
      if (!ack && event.type===WsEventTypes.AGENT_TEXT_DELTA) {
        ack = (async()=>{
          expect((await steer('stale')).ok).toBe(false);
          return steer('live');
        })();
      }
    });
    expect(await ack).toMatchObject({ok:true,value:{turnId:'extra',payload:{status:'STEER_ACK'}}});
    expect(result).toMatchObject({ok:true,value:{payload:{finalOutput:'openedfocus'}}});
    expect((await steer('live')).ok).toBe(false);
  } finally {
    await adapter.shutdown();
    repo.getRawDb().close();
    rmSync(workspaceRoot,{recursive:true,force:true});
  }
},15000);
