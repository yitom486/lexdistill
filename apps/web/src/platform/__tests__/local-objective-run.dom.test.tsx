import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import type { PracticeItemAttempt, PracticePlanRun } from '@lexdistill/protocol';

it('离线客观题重试与结算，重启后按实际题数复盘，定级考独立判分且禁止普通结算', async () => {
  if (process.env['LEX_OBJECTIVE_RUN_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_OBJECTIVE_RUN_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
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
  let run:PracticePlanRun={id:'ordinary',userId,language,createdAt:now,startedAt:now,status:'IN_PROGRESS',
    blocks:[{id:'b',kind:'QUIZ',gradingMode:'AUTO_IMMEDIATE',count:2}]};
  const question={id:'q',prompt:'填空',content:'I ___ yesterday.',type:'FILL_IN_BLANK',testedSkillId:'en.grammar.past',
    correctAnswer:'went',explanation:'过去式',difficultyTier:2};
  let attempts:PracticeItemAttempt[]=[];
  let submitted=0,finished=0;
  const invoke=async(name:string,args:{language:string;runId?:string;request?:unknown})=>{
    expect(args.language).toBe(language);
    const result=(data:unknown)=>({userId,language,data});
    const runId=run.id;
    switch(name){
      case 'local_practice_templates':return result([]);
      case 'local_practice_runs':return result([run]);
      case 'local_practice_run':return result({run,attempts});
      case 'local_practice_run_items':return result({runId,items:[{itemId:'i',blockId:'b',gradingMode:'AUTO_IMMEDIATE',question}]});
      case 'local_submit_placement_answer':
      case 'local_submit_practice_objective':{
        expect(name).toBe(runId === 'exam' ? 'local_submit_placement_answer' : 'local_submit_practice_objective');
        expect(args.request).toEqual({runId,itemId:'i',userAnswer:'go'});
        const saved:PracticeItemAttempt={id:'a',itemId:'i',blockId:'b',runId,status:'GRADED',userAnswer:'go',
          submittedAt:now,gradedAt:now,gradingResult:{testedSkillId:question.testedSkillId,source:'AUTO_IMMEDIATE',
            gradedBy:'rust',isCorrect:false,score:0,correctAnswer:'went',explanation:'过去式'}};
        if (++submitted===1) return result({...saved,runId:'elsewhere'});
        if (submitted===2) return result({...saved,gradingResult:{...saved.gradingResult,score:1}});
        attempts=[saved];
        return result(saved);
      }
      case 'local_finalize_practice_run':
        expect(args.runId).toBe(runId);
        if(++finished===1) return result({...run,status:'COMPLETED',completedAt:now,language:'ja'});
        run={...run,status:'COMPLETED',completedAt:now};
        return result(run);
      case 'local_practice_summary':return result({runId,userId,language,source:'local',summary:'完成实际组到的 1 题',totalItems:1,
        submittedCount:1,gradedCount:1,correctCount:0,averageScore:0,commonIssues:[],nextPlanSuggestions:[],generatedAt:now});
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
  const answer=async()=>{
    await wait(()=>!!doc.querySelector('input'));
    const field=doc.querySelector('input')!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype,'value')!.set!.call(field,'go');
      field.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    return field;
  };
  try{
    const {default:LocalPracticePlans}=await import('../../components/review/LocalPracticePlans.js');
    const {PracticeRunWorkbench}=await import('../../components/practice/PracticeRunWorkbench.js');
    onlineManager.setOnline(false);
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    globalThis.fetch=Object.assign(async(url:Parameters<typeof fetch>[0])=>{
      http.push(new URL(String(url),'http://localhost').pathname);
      throw new Error('Gateway');
    },{preconnect:original.preconnect});
    const render=(ui: React.ReactNode)=>act(async()=>dom.root.render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    const offline=()=>render(<LocalPracticePlans userId={userId} language="en"/>);
    const restart=async()=>{await render(null);client.clear();};
    await offline();
    await click('进行中');
    const field=await answer();
    expect(doc.body.textContent).not.toContain('went');
    for(let n=1;n<=2;n++){
      await click('提交答案');
      await see('判分回执');
      expect(field.value).toBe('go');
      expect(button('完成练习')?.disabled).toBe(true);
      expect(submitted).toBe(n);
    }
    await click('提交答案');
    await see('需复习');
    expect(field.disabled).toBe(true);
    await restart();
    await render(<PracticeRunWorkbench userId={userId} runId={run.id} language="en"/>);
    await see('需复习');
    await click('完成练习');
    await see('结算回执');
    await click('完成练习');
    await see('完成实际组到的 1 题');
    await restart();
    await offline();
    await click('已完成');
    await see('已提交 1/1');
    expect(button('完成练习')).toBeUndefined();
    expect(submitted).toBe(3);
    expect(finished).toBe(2);
    expect(http).toEqual([]);
    await restart();
    onlineManager.setOnline(true);
    run={...run,id:'exam',status:'IN_PROGRESS'};
    attempts=[];
    await render(<PracticeRunWorkbench placement userId={userId} runId={run.id} language="en"/>);
    await answer();
    await click('提交答案');
    await see('需复习');
    expect(button('完成练习')).toBeUndefined();
    expect(doc.body.textContent).not.toContain('参考答案');
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
