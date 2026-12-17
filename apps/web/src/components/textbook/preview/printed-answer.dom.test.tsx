import { expect, it } from 'bun:test';
import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../../toc/__tests__/dom-setup.js';

it('keeps PDF answers hidden until recognition and requires manual review before grading',async () => {
  if (process.env['PRINTED_REVIEW_DOM_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath,'test','--path-ignore-patterns','**/dist/**',import.meta.path],{
      env:{...process.env,PRINTED_REVIEW_DOM_CHILD:'1'},stdout:'pipe',stderr:'pipe',
    });
    const [exit,output] = await Promise.all([child.exited,new Response(child.stderr).text()]);
    expect({exit,output:exit ? output : ''}).toEqual({exit:0,output:''});
    return;
  }
  const dom = await setupDom(true);
  const { PreviewExercise } = await import('./PreviewExercise.js');
  const { usePreferencesStore } = await import('../../../stores/usePreferencesStore.js');
  usePreferencesStore.setState({ coachModelId:'chosen',coachEffort:'low' });
  const client = new QueryClient();
  const document = dom.dom.window.document;
  const original = globalThis.fetch;
  const receipt = { page:5,token:'a'.repeat(64),expiresAt:new Date(Date.now()+30000).toISOString() };
  const result = {lesson:'第1课',group:'练习II-1',slots:[{number:2,answers:['です','でした']}]};
  const key = {...result,page:5,endPage:6,runtime:'codex-native',model:'chosen',confirmedAt:new Date().toISOString(),fingerprint:'f'.repeat(64)};
  const calls:string[] = [];
  globalThis.fetch = Object.assign(async (input:string|URL|Request,init?:RequestInit) => {
    const action = String(input).split('/').pop()!;
    const body = JSON.parse(String(init?.body));
    calls.push(action);
    switch (action) {
      case 'locate': return Response.json({lesson:result.lesson,group:null,first:2,count:1,hintPage:5});
      case 'preview': {
        expect(body.includeNext).toBe(true);
        return Response.json({...receipt,png:'AAAA',nextPng:'BBBB'});
      }
      case 'read':
        expect(body.consent).toBe(true);
        expect(body.groupHint).toBe(result.group);
        expect(body.preview.nextPng).toBe('BBBB');
        expect(body.filePath).toBeUndefined();
        return Response.json({...receipt,result,model:body.model,endPage:6,groupHint:body.groupHint});
      case 'confirm':
        expect(body.confirmed).toBe(true);
        return Response.json(key);
      default: throw new Error(action);
    }
  },{preconnect:original.preconnect});
  const button = (label:string) => Array.from(document.querySelectorAll('button')).find(b=>b.textContent?.includes(label));
  const click = async (label:string) => {
    await act(async () => { button(label)!.click(); });
    await act(async () => { await Bun.sleep(25); });
  };
  const render = async (verified:boolean) => act(async () => {
    dom.root.render(<QueryClientProvider client={client}><PreviewExercise index={0} temporary={false}
      scope={{documentId:'book',chapterId:'chapter',chapterTitle:'第1课',language:'ja',knowledge:[],rubricVersion:'textbook-grade-v1'}}
      exercise={{id:'id',type:'FILL_BLANK',source:'TEXTBOOK',prompt:'练习II-1 (1) 田中（ ）',answer:['旧'],
        difficultyTier:1,difficultyReason:'easy',printedKey:verified ? key : null}} /></QueryClientProvider>);
  });
  try {
    await render(false);
    expect(document.querySelector('textarea')).toBeNull();
    await click('核对原书答案');
    expect(document.querySelector<HTMLInputElement>('input[type=number]')?.value).toBe('5');
    await act(async () => {
      const input = document.querySelector('input')!;
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype,'value')!.set!.call(input,'/book.pdf');
      input.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label="包含下一页"]')!.click();
    });
    await click('本地预览');
    expect(document.querySelectorAll('img')).toHaveLength(2);
    expect(button('发送两页并识别')?.disabled).toBe(true);
    await act(async () => {
      const input = document.querySelector<HTMLInputElement>('[aria-label="原书栏目名"]')!;
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype,'value')!.set!.call(input,result.group);
      input.dispatchEvent(new dom.dom.window.Event('input',{bubbles:true}));
    });
    expect(document.querySelector('img')?.alt).toContain('第 5 页');
    expect(calls).toEqual(['locate','preview']);
    await click('发送两页并识别');
    expect(document.body.textContent).toContain('です / でした');
    expect(document.body.textContent).not.toContain('旧');
    expect(calls).toEqual(['locate','preview','read']);
    await click('确认与原书一致');
    expect(calls).toEqual(['locate','preview','read','confirm']);
    await render(true);
    expect(document.querySelector('textarea')).not.toBeNull();
    expect(document.body.textContent).not.toContain('でした');
  } finally { dom.teardown(); client.clear(); globalThis.fetch = original; }
});
