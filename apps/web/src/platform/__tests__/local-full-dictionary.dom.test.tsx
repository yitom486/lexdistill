import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';

it('完整查词、例句缓存和安装回执按请求隔离，只有例句未命中才请求生成', async () => {
  if (process.env['LEX_FULL_DICT_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath,'test',import.meta.path],{
      env:{...process.env,LEX_FULL_DICT_CHILD:'1'},stdout:'pipe',stderr:'pipe',
    });
    const [exit,stdout,stderr] = await Promise.all([child.exited,new Response(child.stdout).text(),new Response(child.stderr).text()]);
    expect({exit,output:exit ? stdout+stderr : ''}).toEqual({exit:0,output:''});
    return;
  }
  const dom = await setupDom(true);
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const http: string[] = [];
  const commands: string[] = [];
  const userId = 'student_web_01';
  const entry = { id:'test',language:'ja',headword:'雨',meanings:['rain'],sourceLabel:'book',licenseNote:'CC',
    pronunciation:{pitch:{positions:[1]}}, frequencies:[{source:'book',value:8}] };
  const pkg = { id:'kanjium-pitch',language:'ja',provider:'Test',version:'1',sourceUrl:'https://example.org/test',
    licenseName:'Test',licenseUrl:'https://example.org',attribution:'Test',description:'Test',installMode:'on_demand',
    installerReady:true,installed:true,entryCount:5,installedAt:'2026-01-01T00:00:00.000Z',enabled:true,priority:1 };
  const requests: Record<string, unknown>[] = [];
  let invalid = false;
  const invoke = async (cmd:string, args:Record<string,unknown>) => {
    commands.push(cmd);
    if (cmd==='local_full_lookup') {
      const request = args['request'] as Record<string,unknown>;
      requests.push(request);
      return {...request,userId:invalid?'other':userId,entries:[entry],kind:'direct'};
    }
    if (cmd==='local_term_examples') {
      const term = args['term'] as Record<string,unknown>;
      return {...term,reading:invalid?'bad':term['reading'],examples:term['headword']==='空'?[]:
        [{sentence:'雨の日',translation:'雨天',cached:true}]};
    }
    if (cmd==='local_install_dictionary') return {...pkg,id:invalid?'other':pkg.id};
    if (cmd==='local_import_dictionary' || cmd==='local_import_zip') return {...pkg,id:'yomitan-custom-book',
      licenseName:'用户自备（未验证）',licenseUrl:'',sourceUrl:'local-file',language:invalid?'en':'ja'};
    throw Error(cmd);
  };
  const doc = dom.dom.window.document;
  const wait = async (text:string) => {
    for(let i=0;i<90&&!doc.body.textContent?.includes(text);i++) await act(async()=>{ await Bun.sleep(10); });
    expect(doc.body.textContent).toContain(text);
  };
  const click = (id:string) => act(async()=>{doc.getElementById(id)!.click();});
  try {
    globalThis.fetch = (async url => {
      const path=String(url);
      http.push(path);
      return Response.json(path.includes('/examples?') ? { examples:[{sentence:'generated',translation:'生成',cached:false}] } : {entries:[entry]});
    }) as typeof fetch;
    onlineManager.setOnline(false);
    Object.defineProperty(dom.dom.window,'__TAURI__',{value:{core:{invoke}},configurable:true});
    const {useDictionaryLookupQuery,useInstallDictionaryPackageMutation,useInstallCustomDictionaryMutation} = await import('../../queries/dictionary-queries.js');
    const {useTermExamplesQuery} = await import('../../queries/encountered-terms.js');
    function Panel({word}:{word:string}){
      const lookup=useDictionaryLookupQuery('ja',word,'book');
      const examples=useTermExamplesQuery('ja',word,{reading:'あめ'});
      const install=useInstallDictionaryPackageMutation();
      const custom=useInstallCustomDictionaryMutation();
      const found=lookup.data?.entries[0];
      return <div>
        {lookup.error?.message ?? found?.frequencies?.[0]?.value}
        {examples.error?.message ?? examples.data?.[0]?.sentence}
        <button id="install" onClick={()=>install.mutate(pkg.id)}>{install.error?.message ?? install.data?.id}</button>
        <button id="custom" onClick={()=>custom.mutate({language:'ja',filePath:'/tmp/test.zip'})}>{custom.error?.message ?? custom.data?.id}</button>
        <button id="zip" onClick={()=>custom.mutate({language:'ja',file:new File(['PK'],'sample.zip')})}>ZIP</button>
      </div>;
    }
    const render=(word:string)=>act(async()=>dom.root.render(<QueryClientProvider client={client}><Panel word={word}/></QueryClientProvider>));
    await render('雨');
    await wait('8雨の日');
    expect(http).toEqual([]);
    expect(requests[0]).toMatchObject({language:'ja',query:'雨',documentId:'book',actionId:expect.any(String)});
    expect(requests[0]).not.toHaveProperty('userId');
    await click('install');await wait(pkg.id);
    await click('custom');await wait('yomitan-custom-book');
    await click('zip');
    await act(async()=>{await Bun.sleep(20);});
    expect(commands).toContain('local_import_zip');
    invalid=true;
    await render('壊');
    await wait('查词回执');
    await wait('例句回执');
    await click('install');await wait('安装回执');
    await click('custom');await wait('自备词典安装回执');
    expect(http).toEqual([]);
    invalid=false;
    await render('空');
    await wait('离线时无法生成例句');
    expect(http).toEqual([]);
    await act(async()=>onlineManager.setOnline(true));
    await wait('generated');
    expect(http).toHaveLength(1);
    expect(http[0]).toContain('/api/dictionary/examples?');
    await act(async()=>dom.root.render(null));
    Reflect.deleteProperty(dom.dom.window,'__TAURI__');
    await render('雨');
    await wait('generated');
    expect(http.some(p=>p.includes('/api/dictionary/ja?'))).toBe(true);
  } finally {
    await act(async()=>dom.root.render(null));
    globalThis.fetch=original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
},20000);
