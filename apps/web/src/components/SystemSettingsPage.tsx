import { useState } from 'react';
import { Wifi, WifiOff } from 'lucide-react';
import { Tabs, TabsContent, TabsIndicator, TabsList, TabsTrigger } from './ui/tabs.js';
import { useGatewayStore } from '../stores/useGatewayStore.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import { trackToSpeechLang } from '../config/speech-language.js';
import { TtsStudioSettings } from './TtsStudioSettings.js';
import { AudioInputSettings } from './audio/AudioInputSettings.js';
import { ProviderSettingsSection } from './ProviderSettingsSection.js';
import { getPlatform } from '../platform/capabilities.js';
import { SettingsAppUpdateCard } from './settings/SettingsAppUpdateCard.js';
import { SettingsDictionarySection } from './settings/SettingsDictionarySection.js';
import { SettingsAnkiSection } from './settings/SettingsAnkiSection.js';
import { SettingsProfileCard } from './settings/SettingsProfileCard.js';
import { SettingsDataCard } from './settings/SettingsDataCard.js';
import { SettingsSoundEffectsCard } from './settings/SettingsSoundEffectsCard.js';

const sections = [
  ['profile', '学习档案'],
  ['speech', '语音与录音'],
  ['resources', '词典与 Anki'],
  ['model', 'AI 模型'],
  ['app', '应用与数据'],
] as const;

export function SystemSettingsPage() {
  const isConnected = useGatewayStore((s) => s.isConnected);
  const latencyMs = useGatewayStore((s) => s.latencyMs);

  const shell = useLearningShell();
  const speechLang = trackToSpeechLang(shell.track);
  const [section, setSection] = useState<string>('profile');
  const isDesktop = getPlatform().isDesktop();

  return (
    <div className="space-y-6 pb-10">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold text-ink">设置</h1>
        <div className="flex items-center gap-1.5 text-sm font-medium">
          {isConnected ? (
            <span
              className="inline-flex items-center gap-1 text-ink-emerald-600-emerald-400"
              title={latencyMs ? `网关延迟 ${latencyMs}ms（技术详情，按需查看）` : '网关已连接'}
            >
              <Wifi className="h-4 w-4" />
              <span>学习服务已连接</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-accent-ink" title="网关未连接，安装/推送等在线操作不可用">
              <WifiOff className="h-4 w-4" />
              <span>学习服务未连接</span>
            </span>
          )}
        </div>
      </header>

      <Tabs value={section} onValueChange={value => setSection(String(value))}>
        <TabsList aria-label="设置分类" className="max-w-full justify-start overflow-x-auto">
          <TabsIndicator />
          {sections.map(([key, name]) => (
            <TabsTrigger key={key} value={key} className="aria-selected:bg-surface aria-selected:shadow-sm">
              {name}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="profile" className="mt-5">
          <SettingsProfileCard />
        </TabsContent>
        <TabsContent value="speech" className="mt-5 space-y-6">
          <TtsStudioSettings lang={speechLang} />
          <AudioInputSettings />
        </TabsContent>
        <TabsContent value="resources" className="mt-5">
          <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
            <SettingsDictionarySection isConnected={isConnected} active={section === 'resources'} />
            <SettingsAnkiSection isConnected={isConnected} active={section === 'resources'} />
          </div>
        </TabsContent>
        <TabsContent value="model" className="mt-5">
          <ProviderSettingsSection />
        </TabsContent>
        <TabsContent value="app" className="mt-5 space-y-6">
          {isDesktop && <SettingsAppUpdateCard />}
          {isDesktop && <SettingsDataCard />}
          <SettingsSoundEffectsCard />
        </TabsContent>
      </Tabs>
    </div>
  );
}
