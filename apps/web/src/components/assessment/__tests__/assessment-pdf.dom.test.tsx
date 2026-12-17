import { act } from '../../toc/__tests__/dom-setup.js';
import { expect, it } from 'bun:test';
import { sampleExam } from '../../../../../gateway/src/__tests__/assessment-pdf-fixture.js';
import { fakeTextModel } from '../../../../../gateway/src/__tests__/assessment-model-fixture.js';
import { pinProcessToTestRuntime } from '../../../../../gateway/src/modules/library/__tests__/pdf-test-runtime.js';
import { bootDomBackend } from '../../generation/__tests__/generation-dom-harness.js';

it('试卷先预览再授权，AI 推断答案须手动审核', async () => {
  if (!process.env['LEXDISTILL_PDF_IMPORT_TEST']) {
    const child = Bun.spawn([process.execPath,'test','--timeout','45000',import.meta.path], {
      env: { ...process.env, LEXDISTILL_PDF_IMPORT_TEST: '1' }, stdout: 'ignore', stderr: 'pipe',
    });
    const [exit, output] = await Promise.all([child.exited,new Response(child.stderr).text()]);
    expect({exit,output:exit?output.slice(-2000):''}).toEqual({exit:0,output:''});
    return;
  }
  pinProcessToTestRuntime();
  const mock=fakeTextModel();
  const h=await bootDomBackend(true,mock.adapter);
  const see=(text:string)=>h.waitFor(()=>h.doc.body.textContent?.includes(text)===true);
  try {
    await h.click('题库与测验');
    await see('导入题库');
    await h.click('导入题库');
    await h.click('PDF 试卷');
    const file=new File([new Uint8Array(await sampleExam(['She ___ here. A. is B. are','They ___ here.']))],'lesson.pdf');
    const picker=h.doc.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(picker,'files',{value:[file],configurable:true});
    await act(async()=>{picker.dispatchEvent(new Event('change',{bubbles:true}));});
    await h.click('本人原创');
    await h.click('预览试卷页');
    await see('确认发送并识别');
    expect(h.doc.querySelectorAll('img[alt="试卷第 1 页"]')).toHaveLength(1);
    expect(mock.sent).toHaveLength(0);
    await h.typeIn(h.doc.body,'试卷来源','单元测试');
    expect(h.doc.body.textContent).not.toContain('确认发送并识别');
    await h.click('预览试卷页');
    await h.waitFor(()=>Boolean(h.doc.querySelector('button[aria-label="确认发送并识别"]:not(:disabled)')));
    mock.control.output=JSON.stringify({complete:true,questions:[{page:1,answerSource:'inferred',answerPage:null,keyQuote:null,
      content:{type:'choice',skillId:'en.grammar.verb',level:null,passage:null,prompt:'She ___ here.',options:['is','are'],answer:'A',explanation:'第三人称单数。'}}]});
    await h.click('确认发送并识别');
    await see('答案由 AI 推断');
    await see('已识别 1 题');
    expect(h.doc.querySelectorAll('img[alt="试卷第 1 页"]')).toHaveLength(1);
    expect(h.doc.body.textContent).not.toContain('确认发送并识别');
    expect(h.repo.assessment(h.userId,'en').pending().items).toHaveLength(1);
    await h.click('确认可用');
    await h.waitFor(()=>h.repo.assessment(h.userId,'en').pending().items.length===0);
    await h.click('预览试卷页');
    await see('所选范围含已识别的页面');
    expect(h.doc.body.textContent).not.toContain('确认发送并识别');
    await h.click('预览下一页（第 2 页）');
    await h.waitFor(()=>Boolean(h.doc.querySelector('img[alt="试卷第 2 页"]')));
    await see('确认发送并识别');
    expect(mock.imageCounts).toEqual([1]);
  } finally {await h.cleanup();}
},50000);
