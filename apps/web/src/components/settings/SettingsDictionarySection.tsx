import { useState } from 'react';
import { BookOpen, ChevronRight } from 'lucide-react';
import { Button } from '../ui/button.js';
import { sound } from '../../utils/audio.js';
import { DictionaryPackageList } from './DictionaryPackageList.js';
import { CustomDictionaryImport } from './CustomDictionaryImport.js';
import { detectTauri } from '../../platform/capabilities.js';
import { useLearningShell } from '../../hooks/useLearningShell.js';
import { AnkiTemplateWorkbench } from '../AnkiTemplateWorkbench.js';

interface SettingsDictionarySectionProps {
  isConnected: boolean;
  active: boolean;
}

export function SettingsDictionarySection({ isConnected, active }: SettingsDictionarySectionProps) {
  const shell = useLearningShell();
  const [cardWorkbenchOpen, setCardWorkbenchOpen] = useState(false);

  return (
    <div id="settings-dictionaries" className="space-y-4 rounded-3xl border border-line bg-surface p-5 shadow-sm sm:p-6">
      <div className="flex items-center justify-between font-medium text-ink-mute">
        <div className="flex items-center gap-1.5">
          <BookOpen className="w-3.5 h-3.5 text-tone-amber-500" />
          <span>离线词典包</span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 gap-1 px-2 text-sm"
          onClick={() => {
            sound.playClick();
            setCardWorkbenchOpen(true);
          }}
        >
          卡片模板
          <ChevronRight className="w-3 h-3" />
        </Button>
      </div>
      {!isConnected && !detectTauri() && (
        <p className="text-xs text-ink-ghost">离线时不可安装词典包，安装需要连接网关。</p>
      )}
      <DictionaryPackageList active={active} isConnected={isConnected} />
      <CustomDictionaryImport initialLanguage={shell.track} isConnected={isConnected} />
      <AnkiTemplateWorkbench open={cardWorkbenchOpen} onOpenChange={setCardWorkbenchOpen} />
    </div>
  );
}
