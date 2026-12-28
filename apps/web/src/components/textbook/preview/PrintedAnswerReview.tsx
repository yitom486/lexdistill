import type { PrintedRef } from '@lexdistill/protocol';
import { usePrintedAnswer } from '../../../queries/printed-answer.js';
import { DEFAULT_USER_ID } from '../../../queries/query-keys.js';
import { useUserProfileStore } from '../../../stores/useUserProfileStore.js';
import { Switch } from '../../ui/switch.js';
import { Button } from '../../ui/button.js';
import { Input } from '../../ui/input.js';

export function PrintedAnswerReview({exerciseRef}:{exerciseRef:PrintedRef}) {
  const userId = useUserProfileStore(state => state.profile.userId) || DEFAULT_USER_ID;
  return <Review key={JSON.stringify([userId,exerciseRef])} userId={userId} exerciseRef={exerciseRef} />;
}

function Review({userId,exerciseRef}:{userId:string; exerciseRef:PrintedRef}) {
  const flow = usePrintedAnswer(userId,exerciseRef);
  const {locate,pick,preview,read,confirm,pending,model} = flow;
  const target = locate.data;
  const draft = read.data;
  return <section aria-label="原书答案核对" className="space-y-3 text-sm">
    <p className="text-ink-muted">核对原书答案后再作答。核对过程不计入成绩。</p>
    {!target && <Button variant="outline" disabled={pending} onClick={() => locate.mutate()}>核对原书答案</Button>}
    {target && <>
      <p>{target.lesson} · {target.group ?? '待补充栏目名'} · 原题 {target.first}–{target.first+target.count-1}</p>
      <p className="text-ink-muted">{target.hintPage ? '目录提示答案从 PDF 第 '+target.hintPage+' 页开始。' : '目录没有唯一的答案起页。'}请填写包含本题答案的 PDF 文件页码。</p>
      <div className="flex flex-wrap items-end gap-2">
        <Button variant="outline" disabled={pending} onClick={() => pick.mutate()}>选择原 PDF</Button>
        <Input className="min-w-40 flex-1" label="原文件路径" value={flow.filePath} disabled={pending} onChange={flow.updatePath} />
        <Input className="w-28" label="PDF 页码" type="number" min={1} value={flow.page} disabled={pending} onChange={flow.updatePage} />
        <label className="flex items-center gap-2 py-2">
          <Switch checked={flow.includeNext} onCheckedChange={flow.toggleNext} disabled={pending} aria-label="包含下一页" />
          包含下一页
        </label>
        <Button variant="outline" disabled={pending || !flow.filePath || !(Number(flow.page)>0)} onClick={flow.previewPage}>
          {preview.isPending ? '正在读取…' : '本地预览'}
        </Button>
      </div>
      {preview.data && <div className="grid gap-4 lg:grid-cols-2">
        <div className="max-h-96 overflow-auto rounded-xl border border-line-soft">
          <img className="min-w-full max-w-none" alt={'PDF 第 '+preview.data.page+' 页原图'} src={'data:image/png;base64,'+preview.data.png} />
          {preview.data.nextPng && <img className="min-w-full max-w-none border-t border-line-soft"
            alt={'PDF 第 '+(preview.data.page+1)+' 页原图'} src={'data:image/png;base64,'+preview.data.nextPng} />}
        </div>
        <div className="space-y-3">
          {!draft && !read.isError && <>
            {target.group === null && <>
              <p>导入时没有保留题组标题。请对照原题填写对应的栏目名称，无法确认时请勿提交。</p>
              <Input label="原书栏目名" aria-label="原书栏目名" value={flow.groupHint} maxLength={80}
                disabled={pending} onChange={flow.updateHint} />
            </>}
            <p>{model.modelId ? '只向 '+model.modelId+' 发送所选'+(preview.data.nextPng ? '两页' : '一页')+'图片和定位信息。' : '请先在本课练习上方选择模型。'}</p>
            <Button disabled={pending || !model.modelId || (!target.group && !flow.groupHint.trim())} onClick={() => read.mutate()}>
              {read.isPending ? '正在识别…' : preview.data.nextPng ? '发送两页并识别' : '发送此页并识别'}
            </Button>
          </>}
          {draft && <>
            <p>{draft.result.lesson} · {draft.result.group} · {draft.model.modelId}</p>
            <ol>{draft.result.slots.map(slot => <li key={slot.number} className="border-b border-line-soft py-2">
              原题 {slot.number}　{slot.answers.join(' / ')}
            </li>)}</ol>
            <p>请逐空对照原图。若有误，请重新预览。确认后将作为本题判分依据。</p>
            <Button disabled={pending || confirm.isSuccess || (confirm.isError && !flow.retrySave)} onClick={() => confirm.mutate()}>
              {confirm.isSuccess ? '已核对，请刷新练习' : flow.retrySave ? '重试保存' : '确认与原书一致'}
            </Button>
          </>}
        </div>
      </div>}
      {(read.isPending || preview.isPending) && <Button variant="outline" onClick={flow.cancel}>取消</Button>}
    </>}
    {flow.error && <p role="alert">{flow.error.message} {flow.retrySave ? '可在本次预览有效期内重试保存。' : '请重新预览后再试。'}</p>}
  </section>;
}
