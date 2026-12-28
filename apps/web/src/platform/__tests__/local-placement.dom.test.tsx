import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { blueprintFor } from '@lexdistill/learning';

it('桌面技能画像中续考、提交和分项回执校验均无需网关', async () => {
  if (process.env['LEX_PLACEMENT_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_PLACEMENT_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  const http: string[] = [];
  const now = '2026-12-12T12:00:00.000Z';
  const language = 'en';
  const targetLevel='BEGINNER';
  const runId='exam-run';
  const examId='exam';
  const blueprint=blueprintFor(language,targetLevel)!;
  const exam={id:examId,userId,language,targetLevel,status:'pending',runId,createdAt:now,blueprint};
  const groups=blueprint.groups.map(({key,label,items,minCorrect},i)=>({
    key,label,items,minCorrect,distinct:items,graded:items,correct:i===2?2:items,thin:false,met:i!==2,
  }));
  const result={level:'NOVICE',passed:false,accuracy:0.9,graded:20,blueprintVersion:blueprint.version,
    groups,distinctItems:20,failReasons:['冠词未达标（2/4，线 3）'],uncoveredGroups:[]};
  let invalid='';
  let starts=0;
  const invoke=async(name:string,args:Record<string,unknown>)=>{
    const wrap=(data:unknown)=>({userId:invalid==='owner'?'other':userId,language,data});
    switch(name){
      case 'local_level_info':return wrap({level:'NOVICE',hint:'练习后可以考级'});
      case 'local_skill_radar':return {userId,targetLanguage:language,allMetrics:[],
        evidence:{attempts:0,correct:0,accuracy:null,observedSkillCount:0}};
      case 'local_start_placement':
        if (invalid === 'letters') throw new Error('请先完成字母练习');
        expect(args).toEqual({language,targetLevel});
        starts++;
        return wrap({exam,runId:invalid==='run'?'different':runId});
      case 'local_practice_run':return wrap({run:{id:runId,userId,language,createdAt:now,startedAt:now,status:'IN_PROGRESS',
        blocks:[{id:'b',kind:'QUIZ',gradingMode:'AUTO_IMMEDIATE',count:20}]},attempts:[]});
      case 'local_practice_run_items':return wrap({runId,items:Array.from({length:20},(_,index)=>({
        itemId:'i'+index,blockId:'b',gradingMode:'AUTO_IMMEDIATE',question:{id:'q'+index,prompt:'填空'+index,
          content:'I ___ yesterday.',type:'FILL_IN_BLANK',testedSkillId:'en.grammar.past',
          correctAnswer:'went',explanation:'过去式',difficultyTier:2},
      }))});
      case 'local_finish_placement':
        if (invalid === 'incomplete') throw new Error('至少答完 20 道才交卷');
        expect(args).toEqual({language,examId,runId});
        return wrap({examId:invalid==='exam'?'other':examId,runId,result:{...result,
          ...(invalid==='groups'?{groups:groups.slice(1)}:{}),...(invalid==='verdict'?{passed:true,level:targetLevel}:{}),
          ...(invalid==='count'?{graded:19}:{}),
        }});
      default:throw new Error(name);
    }
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 140 && !test(); i++) await act(async () => { await Bun.sleep(12); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (text: string) => wait(() => !!doc.body.textContent?.includes(text));
  const button=(label:string)=>[...doc.querySelectorAll('button')].find(b=>b.textContent?.trim().startsWith(label));
  const click=async(label:string)=>{
    await wait(()=>button(label)?.disabled===false);
    await act(async()=>button(label)!.click());
  };
  try {
    onlineManager.setOnline(false);
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    globalThis.fetch=Object.assign(async(url:Parameters<typeof fetch>[0])=>{
      http.push(String(url));throw new Error('Gateway');
    },{preconnect:original.preconnect});
    const { LocalSkillPanel }=await import('../../components/learner-dashboard/SkillPanel.js');
    await act(async()=>dom.root.render(<QueryClientProvider client={client}><LocalSkillPanel userId={userId} language={language}/></QueryClientProvider>));
    invalid='letters';
    await click('考初级');
    await see('请先完成字母练习');
    invalid='';
    await click('考初级');
    await see('填空19');
    expect(button('完成练习')).toBeUndefined();
    invalid='incomplete';
    await click('交卷');
    await see('至少答完 20 道才交卷');
    invalid='';
    await click('稍后再考');
    await click('考初级');
    await see('填空19');
    expect(starts).toBe(2);
    expect(doc.body.textContent).not.toContain('至少答完 20 道才交卷');
    await click('交卷');
    await see('冠词未达标');
    expect(doc.body.textContent).toContain('90%');
    const {localStartPlacement,localFinishPlacement}=await import('../placement.js');
    for(invalid of ['owner','run']) await expect(localStartPlacement({language,targetLevel})).rejects.toThrow();
    for(invalid of ['owner','exam','groups','verdict','count']) {
      await expect(localFinishPlacement({examId,runId,language,targetLevel})).rejects.toThrow();
    }
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
