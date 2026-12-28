import { useState } from 'react';
import type { TrackLanguage } from '../../learning/learning-shell.js';
import { useExportApkgMutation } from '../../queries/anki-queries.js';
import { Button } from '../ui/button.js';
import { ApkgImportDialog } from '../ApkgImportDialog.js';

export function LocalApkg({ language }: { language: TrackLanguage }) {
  const [open, setOpen] = useState(false);
  const save = useExportApkgMutation();
  return (
    <section className="space-y-3 rounded-2xl border border-line p-5 text-sm text-ink" aria-label="Anki 文件">
      <p>导出当前语种（{language}）的卡片和基础模板，不含复习进度和媒体原件。</p>
      <div className="flex gap-2">
        <Button variant="outline" disabled={save.isPending} onClick={() => { save.reset(); setOpen(true); }}>导入 APKG</Button>
        <Button disabled={save.isPending} onClick={() => save.mutate({ language })}>
          {save.isPending ? '正在导出…' : '导出 APKG'}
        </Button>
      </div>
      {save.isError && <p role="alert">{save.error.message}</p>}
      {save.isSuccess && <p role="status">{save.data === null ? '已取消导出' :
        'noteCount' in save.data && `已导出 ${save.data.noteCount} 张至 ${save.data.filename}${save.data.truncated ? '（达到导出上限）' : ''}`}</p>}
      {open && <ApkgImportDialog open onOpenChange={setOpen} language={language} />}
    </section>
  );
}
