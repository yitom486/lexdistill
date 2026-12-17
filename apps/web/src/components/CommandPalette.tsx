import React, { useState, useEffect, useRef } from 'react';
import { Search, ArrowRight, Command } from 'lucide-react';
import { sound } from '../utils/audio.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from './ui/dialog.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { cn } from '../lib/utils.js';

export interface CommandAction {
  id: string;
  category: '导航' | '系统设置';
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  shortcut?: string;
  keyCode?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  actions: CommandAction[];
}

export function CommandPalette({ isOpen, onClose, actions }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      sound.playClick();
      const frame = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
  }, [isOpen]);

  const filteredActions = actions.filter((item) => {
    if (!query.trim()) return true;
    const lower = query.trim().toLowerCase();
    return (
      item.title.toLowerCase().includes(lower) ||
      (item.subtitle && item.subtitle.toLowerCase().includes(lower)) ||
      item.category.toLowerCase().includes(lower)
    );
  });

  const selected = filteredActions[selectedIndex] ?? filteredActions[0];
  const selectedId = selected && 'command-' + selected.id;
  useEffect(() => {
    if (isOpen && selectedId) document.getElementById(selectedId)?.scrollIntoView?.({ block: 'nearest' });
  }, [isOpen, selectedId]);

  function handleSearchKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229 ||
        e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !selected) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const count = filteredActions.length;
      const direction = e.key === 'ArrowDown' ? 1 : -1;
      setSelectedIndex((filteredActions.indexOf(selected) + direction + count) % count);
    } else if (e.key === 'Enter' && !e.repeat) {
      e.preventDefault();
      selected.onSelect();
      onClose();
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="top-20 sm:top-24 max-h-[calc(100dvh-7rem)] max-w-2xl translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:rounded-2xl"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">快捷指令面板</DialogTitle>
        <DialogDescription className="sr-only">
          搜索页面和系统设置，用方向键选择并按回车执行
        </DialogDescription>

        <div className="flex items-center px-4 border-b border-line-hairline bg-surface">
          <Search className="w-5 h-5 text-accent-ink mr-3 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            role="combobox"
            aria-expanded={isOpen}
            aria-label="搜索页面或指令"
            aria-controls="command-results"
            aria-activedescendant={selectedId}
            onChange={e => { setQuery(e.target.value); setSelectedIndex(0); }}
            onKeyDown={handleSearchKey}
            placeholder="搜索阅读、写作、学习历史或设置…"
            className="w-full py-4 bg-transparent text-ink placeholder-ink-mute outline-none text-base"
          />
          <kbd className="hidden sm:inline-flex items-center gap-1 px-2 py-1 text-xs font-mono text-ink-mute bg-surface rounded border border-line">
            ESC
          </kbd>
        </div>

        <div role="listbox" id="command-results" aria-label="可用指令" className="min-h-0 max-h-[60dvh] overflow-y-auto overscroll-contain p-2">
          {filteredActions.length === 0 ? (
            <div className="py-12 text-center text-ink-mute">
              <p className="text-sm">未找到与 &quot;{query}&quot; 相关的指令</p>
              <p className="text-xs mt-1 text-accent-ink">
                试试做题、卡片、学习历史或主题
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              {filteredActions.map((action, idx) => {
                const isSelected = action === selected;
                return (
                  <Button
                    key={action.id}
                    id={'command-' + action.id}
                    role="option"
                    tabIndex={-1}
                    aria-selected={isSelected}
                    variant="ghost"
                    onClick={() => {
                      action.onSelect();
                      onClose();
                    }}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    className={cn(
                      'h-auto w-full justify-between px-3 py-2.5 rounded-xl text-left font-normal transition-colors',
                      isSelected
                        ? 'border border-action/30 bg-selection text-selection-ink hover:bg-selection hover:text-selection-ink'
                        : 'border border-transparent hover:bg-surface-dim'
                    )}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={cn(
                          'p-2 rounded-lg shrink-0',
                          isSelected
                            ? 'bg-action text-on-action'
                            : 'bg-surface-dim text-ink-mute'
                        )}
                      >
                        {action.icon}
                      </div>
                      <div className="truncate">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold truncate">{action.title}</span>
                          <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                            {action.category}
                          </Badge>
                        </div>
                        {action.subtitle && (
                          <p className="text-xs text-ink-mute truncate mt-0.5">
                            {action.subtitle}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 ml-2">
                      {action.shortcut && (
                        <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[11px] font-mono text-ink-mute bg-surface rounded border border-line">
                          {action.shortcut}
                        </kbd>
                      )}
                      {isSelected && (
                        <ArrowRight className="w-4 h-4 text-accent-ink" />
                      )}
                    </div>
                  </Button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-4 py-2 text-[11px] text-ink-mute bg-surface-dim border-t border-line-hairline">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="font-mono bg-line-soft px-1 rounded">↑</kbd>{' '}
              <kbd className="font-mono bg-line-soft px-1 rounded">↓</kbd>{' '}
              切换选项
            </span>
            <span>
              <kbd className="font-mono bg-line-soft px-1 rounded">Enter</kbd>{' '}
              执行
            </span>
          </div>
          <div className="flex items-center gap-1 text-action">
            <Command className="w-3.5 h-3.5" />
            <span>快捷指令面板</span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
