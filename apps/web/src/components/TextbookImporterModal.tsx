import { useState } from 'react';
import {
  BookOpen,
  AlertCircle,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog.js';
import { Button } from './ui/button.js';
import { TextbookPipelineImporterTab } from './importer/TextbookPipelineImporterTab.js';

interface TextbookImporterModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** 已有教材（无 documentId 的未入库书不列入） */
  existingBooks?: Array<{ documentId: string; title: string; lessons: number }>;
  /** 直接激活选择已入库教材 */
  onSelectBook?: ((documentId: string) => void) | undefined;
}

export function TextbookImporterModal({
  isOpen,
  onClose,
  existingBooks = [],
  onSelectBook,
}: TextbookImporterModalProps) {
  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [parseError, setParseError] = useState<string | null>(null);

  // 文件状态（共享于流水线面板）
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfPath, setPdfPath] = useState<string>('');
  const [pdfNote, setPdfNote] = useState<string | null>(null);
  const [pdfFileError, setPdfFileError] = useState<string | null>(null);
  const [docPath, setDocPath] = useState<string>('');
  const [docUrl, setDocUrl] = useState<string>('');
  const [docNote, setDocNote] = useState<string | null>(null);

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={`overflow-hidden flex flex-col p-0 gap-0 bg-surface-warm text-ink transition-all duration-[var(--motion-dialog-expand-duration)]
          ${isExpanded 
            ? 'w-[96vw] max-w-[96vw] h-[94vh] max-h-[94vh] rounded-2xl' 
            : 'w-[92vw] max-w-5xl lg:max-w-6xl h-[88vh] max-h-[88vh] rounded-2xl'
          }`}
        showCloseButton
      >
        <DialogHeader className="px-6 py-4.5 border-b border-line-soft bg-paper-soft text-left shrink-0">
          <div className="flex items-center justify-between pr-10">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-surface border border-line text-ink">
                <BookOpen className="w-5 h-5 text-accent-ink" />
              </div>
              <div>
                <DialogTitle className="font-serif text-lg font-bold text-ink">
                  教材导入
                </DialogTitle>
                <DialogDescription className="text-xs text-ink-muted">
                  选取教材、对齐目录物理页码，调动 Agent 并发池进行多会话结构化提炼入库。
                </DialogDescription>
              </div>
            </div>

            {/* 宽屏全屏视界切换按钮 */}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIsExpanded(!isExpanded)}
              className="text-xs text-ink-muted hover:text-ink hidden md:flex items-center gap-1.5 h-8 px-2.5"
              title={isExpanded ? '缩小窗口' : '沉浸全屏'}
            >
              {isExpanded ? (
                <>
                  <Minimize2 className="w-3.5 h-3.5" />
                  <span>还原</span>
                </>
              ) : (
                <>
                  <Maximize2 className="w-3.5 h-3.5" />
                  <span>宽屏大视界</span>
                </>
              )}
            </Button>
          </div>
        </DialogHeader>

        <div className="p-6 overflow-y-auto space-y-4 flex-1 min-h-0">
          <TextbookPipelineImporterTab
            pdfFile={pdfFile}
            setPdfFile={setPdfFile}
            pdfPath={pdfPath}
            setPdfPath={setPdfPath}
            docPath={docPath}
            setDocPath={setDocPath}
            docUrl={docUrl}
            setDocUrl={setDocUrl}
            pdfNote={pdfNote}
            setPdfNote={setPdfNote}
            pdfFileError={pdfFileError}
            setPdfFileError={setPdfFileError}
            docNote={docNote}
            setDocNote={setDocNote}
            setParseError={setParseError}
            existingBooks={existingBooks}
            onClose={onClose}
            {...(onSelectBook ? { onSelectBook } : {})}
          />

          {parseError && (
            <div className="p-3.5 rounded-xl bg-status-rose-wash border border-status-rose-line-soft flex items-start gap-2.5 text-status-rose-fg text-xs">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span className="leading-relaxed">{parseError}</span>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
