import { useEffect, useMemo } from 'react';
import { Moon, Settings2, Sun } from 'lucide-react';
import { toast } from 'sonner';
import { SIDEBAR_ICONS } from '../components/app-sidebar/sidebar-icons.js';
import type { CommandAction } from '../components/CommandPalette.js';
import { visibleSidebarGroups } from '../config/sidebar-nav.js';
import { getPlatform } from '../platform/capabilities.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useStudySessionStore, type NavigationTab } from '../stores/useStudySessionStore.js';
import { useLearningShell } from './useLearningShell.js';

const digits: Partial<Record<NavigationTab, string>> = {
  TODAY: '1', QUIZ: '2', READING: '3', WRITING: '4', CARDS: '5', MISTAKES: '6', RADAR: '7',
};

function useNavigationKeys(actions: CommandAction[]) {
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.shiftKey) return;
      const toggle = !event.altKey && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
      const navigate = event.altKey && !event.ctrlKey && !event.metaKey;
      if (!toggle && !navigate) return;
      const state = useStudySessionStore.getState();
      if (!state.isCommandOpen) {
        const layers = document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"],[role="listbox"]');
        if (Array.from(layers).some(layer => !layer.closest('[inert],[hidden],[aria-hidden="true"]'))) return;
      }
      if (toggle) {
        event.preventDefault();
        state.toggleCommandOpen();
        return;
      }
      if (state.isCommandOpen) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable], [role="textbox"], [role="combobox"]')) return;
      const action = actions.find(item => item.keyCode && item.keyCode === event.code);
      if (!action) return;
      event.preventDefault();
      action.onSelect();
    }
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [actions]);
}

export function useCommandActions(unresolvedMistakeCount?: number): CommandAction[] {
  const shell = useLearningShell();
  const theme = usePreferencesStore(s => s.theme);
  const toggleTheme = usePreferencesStore(s => s.toggleTheme);
  const navigate = useStudySessionStore(s => s.setActiveTab);
  const actions = useMemo<CommandAction[]>(() => {
    const modifier = /mac/i.test(getPlatform().getUserAgent()) ? '⌥' : 'Alt+';
    const descriptions: Partial<Record<NavigationTab, string>> = {
      ASSESSMENT: '导入题库、模拟考试与复盘', GENERATION: '按目标生成练习题',
      TODAY: '今日任务、短练习和继续上次练习',
      QUIZ: '语法与词汇练习、写作与翻译',
      READING: '本地练习、新闻和阅读复测',
      WRITING: '写作工作室、翻译草稿和批改反馈',
      TEXTBOOK: '打开教材后选择课文与课后练习',
      CARDS: '卡片复习、词典与生词本',
      MISTAKES: unresolvedMistakeCount === undefined ? '错题订正与练习记录' : `还有 ${unresolvedMistakeCount} 道待订正`,
      RADAR: '学习历史、最近 28 天的学习足迹与能力画像',
    };
    const pages = visibleSidebarGroups(shell).flatMap(group => group.items.map((item): CommandAction => {
      const digit = digits[item.id];
      const Icon = SIDEBAR_ICONS[item.icon];
      return {
        id: 'nav-' + item.id, title: item.label, category: '导航',
        subtitle: descriptions[item.id] ?? group.label, icon: <Icon className="size-4" />,
        ...(digit ? { shortcut: modifier + digit, keyCode: 'Digit' + digit } : {}),
        onSelect: () => navigate(item.id),
      };
    }));
    return [
      ...pages,
      { id: 'settings', title: '设置', subtitle: '学习档案、模型、语音、备份和更新', category: '系统设置',
        icon: <Settings2 className="size-4" />, onSelect: () => navigate('SETTINGS') },
      { id: 'theme', title: theme === 'light' ? '切换到深色主题' : '切换到浅色主题', category: '系统设置',
        icon: theme === 'light' ? <Moon className="size-4" /> : <Sun className="size-4" />, onSelect: toggleTheme },
    ];
  }, [shell, theme, toggleTheme, navigate, unresolvedMistakeCount]);
  useNavigationKeys(actions);
  return actions;
}

// 真实课后测验由 useStoredLessonActions 按 documentId 生成。缺少关联时不能宣称已载入专属题目。
export function useStartLessonQuiz() {
  return (_lessonId: string, lessonTitle: string) => {
    toast.error(`《${lessonTitle}》缺少关联的教材文档，无法开始本课测验。请先在教材精读中打开原教材。`);
  };
}
