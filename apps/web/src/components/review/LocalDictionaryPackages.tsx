import type { TrackLanguage } from '../../learning/learning-shell.js';
import { CustomDictionaryImport } from '../settings/CustomDictionaryImport.js';
import { DictionaryPackageList } from '../settings/DictionaryPackageList.js';
import { LocalDictionarySearch } from '../dictionary/LocalDictionarySearch.js';

export default function LocalDictionaryPackages({ language }: { language: TrackLanguage }) {
  return (
    <>
      <LocalDictionarySearch language={language} />
      <section aria-label="离线词典包" className="space-y-2">
        <h2 className="font-medium">本机词典包</h2>
        <p className="text-sm text-ink-muted">本机所有档案共用词典。内置包需联网下载，自备 ZIP 可离线安装。</p>
        <DictionaryPackageList active isConnected={false} />
        <CustomDictionaryImport initialLanguage={language} isConnected={false} />
      </section>
    </>
  );
}
