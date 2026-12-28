import assert from 'node:assert/strict';
import { createDrizzleDb } from '../../../packages/storage-sqlite/src/index.ts';
import { cases } from '../../../apps/gateway/src/__tests__/evaluation/questions.ts';
import type { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { registerItem } from '../../../apps/gateway/src/modules/learning-progress/assessment/item-versions.ts';

export async function decisions(repo: DrizzleLearnerRepository, userId: string, dest: string, mode: string) {
  const db = repo.getRawDb();
  const api = repo.assessment(userId,'en');
  if (mode === 'decision-replay') {
    const data = await Bun.file(dest).json();
    assert.deepEqual(api.review(data.approve), data.approved);
    assert.deepEqual(api.change(data.paper.id,data.restore), data.restored);
    assert.deepEqual(api.read(data.paper.id), data.paper);
    return;
  }
  const deps = { ...createDrizzleDb(db), repo };
  const at = new Date().toISOString();
  const source = {kind:'ai' as const,label:'Synthetic',rights:'original',url:null,digest:'a'.repeat(64),
    parser:'material-v1',model:'fixture',evidence:{kind:'quote' as const,quote:'On Monday'}};
  if (mode === 'decision-categories') {
    for (const {language,id,content} of cases) {
      registerItem(deps,{userId,language},'ai:'+language,id,content,source,at);
    }
    const example = cases[0]!.content;
    if (example.type !== 'choice') throw new Error('missing fixture');
    const extras = [
      {...example,prompt:'Ａｎｓｗｅｒ：Ｂ'},
      {...example,options:['Red','Red\u200b']},
      {...example,options:['A (correct)','B']},
      {...example,prompt:'\u200b'},
      {...example,options:['A','\u200b']},
      {skillId:'en.grammar.tense',type:'fill' as const,prompt:'She ___',passage:null,level:null,answers:['__'],explanation:'Test.'},
    ];
    extras.forEach((q,i)=>registerItem(deps,{userId,language:'en'},'ai:extra','extra-'+i,q,source,at));
    await Bun.write(dest,JSON.stringify({en:api.pending(),ja:repo.assessment(userId,'ja').pending(),ko:repo.assessment(userId,'ko').pending()}));
    return;
  }

  const language='en';
  const versionId = registerItem(deps,{userId,language},'ai:sample','sample-1',cases[0]!.content,source,at).versionId;
  const approve={requestId:'ok',action:'approve' as const,versionId};
  const reject={requestId:'no',action:'reject' as const,versionId};
  const first=api.open({mode:'check',requestId:'check'});
  const paper=await api.answer(first.id,{answers:['A','B','C'],revision:0,assistance:'declared-solo'},'submit');
  const dispute={requestId:'pause',action:'dispute' as const,versionId:paper.items[0]!.versionId,ordinal:0};
  const restore={...dispute,action:'restore' as const,requestId:'resume'};
  db.exec('SAVEPOINT expected');
  const approved=api.review(approve);
  const paused=api.change(first.id,dispute);
  const excluded=api.read(first.id);
  const profile=api.profile();
  const restored=api.change(first.id,restore);
  db.exec('ROLLBACK TO expected; RELEASE expected');
  await Bun.write(dest,JSON.stringify({now:Date.now(),paper,approve,reject,dispute,restore,approved,paused,restored,excluded,profile}));
}
