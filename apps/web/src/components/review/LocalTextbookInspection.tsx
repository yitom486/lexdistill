import { useState } from 'react';
import { getPlatform } from '../../platform/capabilities.js';
import { useTextbookImportInspectionQuery } from '../../queries/textbook-pipeline.js';
import { TextbookImportInspection } from '../importer/TextbookImportInspection.js';
import { Button } from '../ui/button.js';

type Props = { visible: readonly string[]; onOpen: (id: string) => void };

export function LocalTextbookInspection({ visible, onOpen }: Props) {
  const [filePath, setFilePath] = useState('');
  const filename = filePath.split(/[/\\]/).pop() ?? '';
  const check = useTextbookImportInspectionQuery(filePath ? { filePath, filename } : undefined);
  const result = check.isSuccess && !check.isFetching ? check.data : undefined;
  const book = result?.matchedDocument;
  const canOpen = book && visible.includes(book.documentId);
  const choose = async () => {
    const path = await getPlatform().pickFile({ filterName: 'PDF 教材', extensions: ['pdf'] });
    if (path === filePath && path) await check.refetch();
    else if (path) setFilePath(path);
  };
  return <div className="space-y-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" onClick={() => void choose()}>检查本地 PDF</Button>
      {filePath && <>
        <span className="break-all text-ink-muted">{filename}</span>
        <Button variant="ghost" size="sm" onClick={() => setFilePath('')}>关闭检测</Button>
      </>}
    </div>
    {filePath && <>
      <p className="text-ink-muted">只核对本机已保存的内容。识别目录和提取正文需要完整模式。</p>
      <TextbookImportInspection result={result} document={book} pending={check.isFetching}
        error={check.error} onRecheck={() => void check.refetch()} onUse={canOpen ? onOpen : undefined} />
      {book?.hasShreddedAssets && !canOpen && <p className="text-ink-muted">当前语种的教材列表中未找到这本书，请核对语种。</p>}
    </>}
  </div>;
}
