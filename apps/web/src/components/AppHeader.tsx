import { Moon, Sun, PanelLeft, RefreshCw, Search, Sparkles, Languages } from 'lucide-react';
import { UpdateAvailableDot } from './app-header/UpdateAvailableDot.js';
import { useAppUpdateSignal } from './app-header/useAppUpdateSignal.js';
import { Button } from './ui/button.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { sound } from '../utils/audio.js';
import { cn } from '../lib/utils.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { UserProfileModal } from './UserProfileModal.js';
import { useGatewayStore } from '../stores/useGatewayStore.js';
import { getPlatform } from '../platform/capabilities.js';

interface AppHeaderProps {
  onOpenMobileNav?: () => void;
}

export function AppHeader({ onOpenMobileNav }: AppHeaderProps) {
  const theme = usePreferencesStore(s => s.theme);
  const toggleTheme = usePreferencesStore(s => s.toggleTheme);
  const openSearch = useStudySessionStore(s => s.setIsCommandOpen);
  const openTutor = useStudySessionStore(s => s.openTutor);
  const closeTutor = useStudySessionStore(s => s.closeTutor);
  const coachVisible = useStudySessionStore(s => s.isTutorOpen && s.tutorSurface === 'free');
  const connected = useGatewayStore(s => s.isConnected);
  const latency = useGatewayStore(s => s.latencyMs);
  const profile = useUserProfileStore(s => s.setProfileModalOpen);
  const shell = useLearningShell();
  const isDesktop = getPlatform().isDesktop();
  const shortcut = /mac/i.test(getPlatform().getUserAgent()) ? '⌘K' : 'Ctrl+K';
  const { updateChecking, updateAvailable, handleCheckForUpdate } = useAppUpdateSignal(isDesktop);
  const status = connected ? '学习服务已连接' : '学习服务未连接';

  return (
    <header data-tauri-drag-region className="@container/bar z-40 shrink-0 select-none border-b border-line-hairline bg-surface-coal">
      <div data-tauri-drag-region className="flex h-14 items-center gap-1 px-2 sm:h-15 sm:px-4 lg:px-6">
        <Button className="md:hidden" variant="ghost" size="icon" aria-label="打开导航" onClick={onOpenMobileNav}>
          <PanelLeft className="size-5" />
        </Button>
        <Button variant="ghost" className="gap-2 px-2 text-sm text-ink-soft" aria-label="修改学习语言"
          title="修改语言与学习目标" onClick={() => profile(true)}>
          <Languages className="size-[18px]" />
          <span className="hidden @min-[29rem]/bar:inline">{shell.trackName}</span>
        </Button>
        <span role="status" aria-label={status} title={connected && latency ? status + ' · ' + latency + ' ms' : status}
          className={cn('mr-2 size-1.5 shrink-0 rounded-full', connected ? 'bg-action' : 'bg-ember')} />
        <div data-tauri-drag-region className="flex flex-1 justify-center">
          <Button variant="ghost" aria-label="快捷搜索" onClick={() => { sound.playClick(); openSearch(true); }}
            className="size-9 px-0 font-normal text-ink-ghost @min-[37rem]/bar:w-full @min-[37rem]/bar:max-w-[22rem] @min-[37rem]/bar:justify-start @min-[37rem]/bar:rounded-lg @min-[37rem]/bar:bg-surface-dim @min-[37rem]/bar:px-3">
            <Search className="size-4 shrink-0" />
            <span className="hidden flex-1 truncate text-left text-[13px] @min-[37rem]/bar:block">搜索课文、题目或指令</span>
            <kbd className="hidden rounded border border-line bg-surface px-1.5 font-mono text-[11px] @min-[43rem]/bar:block">{shortcut}</kbd>
          </Button>
        </div>
        <Button variant="ghost" aria-label="语言助教" title={coachVisible ? '收起语言助教' : '打开语言助教'}
          aria-pressed={coachVisible} onClick={() => { sound.playClick(); coachVisible ? closeTutor() : openTutor(null); }}
          className={cn('rounded-lg px-2 text-[13px] @min-[33rem]/bar:px-3',
            coachVisible ? 'bg-action text-on-action hover:bg-action-hover hover:text-on-action' : 'bg-selection text-selection-ink')}>
          <Sparkles className="size-4" />
          <span className="hidden @min-[33rem]/bar:inline">语言助教</span>
        </Button>
        {isDesktop && (
          <Button variant="ghost" size="icon" className="relative" aria-label="检查应用更新" title="检查应用更新"
            disabled={updateChecking} onClick={() => void handleCheckForUpdate()}>
            <RefreshCw className={cn('size-4', updateChecking && 'animate-spin')} />
            {updateAvailable && !updateChecking && <UpdateAvailableDot />}
          </Button>
        )}
        <Button variant="ghost" size="icon" aria-label="切换明暗主题"
          title={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'} onClick={toggleTheme}>
          {theme === 'light' ? <Moon className="size-4" /> : <Sun className="size-4" />}
        </Button>
        {isDesktop && <div aria-hidden className="pointer-events-none w-[101px] shrink-0 sm:w-[113px]" />}
      </div>
      <UserProfileModal />
    </header>
  );
}
