import { Button } from '../ui/button.js';
import { cn } from '../../lib/utils.js';
import { sound } from '../../utils/audio.js';
import type { NavigationTab } from '../../stores/useStudySessionStore.js';
import type { LucideIcon } from './sidebar-icons.js';

export interface NavItem {
  id: NavigationTab;
  label: string;
  icon: LucideIcon;
  badge?: string | undefined;
}

interface NavButtonProps {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  onSelect: () => void;
}

export function NavButton({ item, active, collapsed, onSelect }: NavButtonProps) {
  const Icon = item.icon;
  return (
    <Button
      variant="ghost" title={item.label} aria-label={collapsed ? item.label : undefined}
      aria-current={active ? 'page' : undefined}
      onClick={() => { sound.playClick(); onSelect(); }}
      className={cn('h-10 w-full justify-start [@media(max-height:800px)]:h-9 gap-3 rounded-lg px-3 text-sm font-medium',
        collapsed && 'justify-center px-0',
        active && 'bg-selection font-semibold text-selection-ink hover:bg-selection hover:text-selection-ink')}
    >
      <Icon aria-hidden className="size-[18px] shrink-0" strokeWidth={active ? 2.25 : 1.8} />
      {!collapsed && (
        <>
          <span className="flex-1 truncate text-left">{item.label}</span>
          {item.badge && (
            <span className={cn('rounded-full px-1.5 py-0.5 font-mono text-[11px] font-medium',
              active ? 'bg-surface/70 text-selection-ink' : 'bg-surface-dim text-ink-ghost')}>
              {item.badge}
            </span>
          )}
        </>
      )}
    </Button>
  );
}
