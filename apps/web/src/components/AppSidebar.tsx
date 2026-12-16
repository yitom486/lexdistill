import React, { useEffect, useMemo, useRef } from 'react';
import { PanelLeftClose, PanelLeft, BookOpen, Settings2 } from 'lucide-react';
import { Button } from './ui/button.js';
import { Sheet, SheetContent, SheetTitle } from './ui/sheet.js';
import { cn } from '../lib/utils.js';
import { sound } from '../utils/audio.js';
import { usePreferencesStore } from '../stores/usePreferencesStore.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { useStudySessionStore, type NavigationTab } from '../stores/useStudySessionStore.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import { findStudyGoalOption } from '../config/learner-profile-options.js';
import {
  SIDEBAR_NAV_GROUPS,
  buildSidebarOpenState,
  resolveSidebarBadge,
  type SidebarNavItemDef,
  type SidebarRuntimeCounts,
} from '../config/sidebar-nav.js';
import { useCardsQuery, useMistakesQuery, useQuestionsQuery } from '../queries/cards-mistakes-questions.js';
import { useDailyPlanQuery } from '../queries/profile-plan-analysis.js';
import { SIDEBAR_ICONS } from './app-sidebar/sidebar-icons.js';
import { LearnerMonogram } from './app-sidebar/LearnerMonogram.js';
import { SidebarGroups, type SidebarGroup } from './app-sidebar/SidebarGroups.js';
import { NavButton, type NavItem } from './app-sidebar/NavButton.js';

export interface AppSidebarProps {
  /** 可选覆盖；缺省由 TanStack Query 实时计算 */
  quizProgress?: string | undefined;
  cardCount?: number | undefined;
  unresolvedMistakeCount?: number | undefined;
  planProgress?: string | undefined;
  mobileOpen?: boolean | undefined;
  onMobileOpenChange?: ((open: boolean) => void) | undefined;
}

function resolveNavItem(def: SidebarNavItemDef, runtime: SidebarRuntimeCounts): NavItem {
  return {
    id: def.id,
    label: def.label,
    icon: SIDEBAR_ICONS[def.icon],
    badge: resolveSidebarBadge(def.badge, runtime),
  };
}

function resolveLevelBadge(studyGoal: string): string {
  const goalMeta = findStudyGoalOption(studyGoal as Parameters<typeof findStudyGoalOption>[0]);
  if (studyGoal === 'DAILY_CONVERSATION') return '日常交流';
  if (goalMeta?.lang === 'ko') return goalMeta.id === 'TOPIK_I' ? 'TOPIK I' : 'TOPIK II';
  if (studyGoal === 'KAOYAN_EN') return '考研英语';
  if (studyGoal === 'CET6') return '六级 CET-6';
  if (studyGoal === 'CET4') return '四级 CET-4';
  return studyGoal.replace('JLPT_', '');
}

function SidebarBody({
  collapsed,
  quizProgress,
  cardCount,
  unresolvedMistakeCount,
  planProgress,
  onNavigate,
  showDesktopCollapse,
}: {
  collapsed: boolean;
  quizProgress?: string | undefined;
  cardCount?: number | undefined;
  unresolvedMistakeCount?: number | undefined;
  planProgress?: string | undefined;
  onNavigate: (tab: NavigationTab) => void;
  showDesktopCollapse?: boolean | undefined;
}) {
  const setSidebarCollapsed = usePreferencesStore((s) => s.setSidebarCollapsed);
  const activeTab = useStudySessionStore((s) => s.activeTab);
  const shell = useLearningShell();
  const userProfile = useUserProfileStore((s) => s.profile);
  const dailyTask = useUserProfileStore((s) => s.dailyTask);
  const setOpenProfileModal = useUserProfileStore((s) => s.setProfileModalOpen);

  const savedGroups = usePreferencesStore(s => s.sidebarGroups);
  const toggleGroup = usePreferencesStore(s => s.toggleSidebarGroup);
  const openGroups = { ...buildSidebarOpenState(), ...savedGroups };

  const runtime = useMemo<SidebarRuntimeCounts>(
    () => ({ quizProgress, cardCount, unresolvedMistakeCount, planProgress }),
    [quizProgress, cardCount, unresolvedMistakeCount, planProgress]
  );

  const groups = useMemo<SidebarGroup[]>(
    () =>
      SIDEBAR_NAV_GROUPS.map((group) => ({
        id: group.id,
        label: group.label,
        items: group.items
          .filter(
            (item) =>
              (!item.tracks || item.tracks.includes(shell.track)) &&
              shell.allowedTabs.includes(item.id)
          )
          .map((item) => resolveNavItem(item, runtime)),
      })).filter((group) => group.items.length > 0),
    [runtime, shell.track, shell.allowedTabs]
  );

  const todayCompleted = dailyTask.quizzesCount + dailyTask.cardsReviewedCount;
  const todayTarget = dailyTask.dailyGoalQuizzes + dailyTask.dailyGoalCards;
  const todayPercent = Math.min(100, Math.round((todayCompleted / Math.max(todayTarget, 1)) * 100));

  return (
    <aside
      className={cn(
        'flex flex-col min-h-0 border-r border-line-hairline bg-surface-coal h-full',
        collapsed ? 'w-[4.5rem]' : 'w-[14.5rem]',
        'transition-[width,background-color,border-color,color]'
      )}
    >
      <div data-tauri-drag-region className="flex h-14 shrink-0 items-center justify-between px-3 sm:h-15">
        {(!collapsed || !showDesktopCollapse) && (
          <Button variant="ghost" aria-label="回到今日学习" onClick={() => onNavigate('TODAY')}
            className="gap-2.5 px-1.5 text-xl font-bold tracking-tight text-ink">
            <span className="grid size-8 place-items-center rounded-[10px] bg-action text-on-action">
              <BookOpen className="size-5" strokeWidth={2.2} />
            </span>
            LexDistill
          </Button>
        )}
        {showDesktopCollapse && (
          <Button variant="ghost" size="icon" title={collapsed ? '展开侧边栏' : '折叠侧边栏'}
            aria-label={collapsed ? '展开侧边栏' : '折叠侧边栏'}
            className="mx-auto last:mr-0 only:mr-auto"
            onClick={() => { sound.playClick(); setSidebarCollapsed(!collapsed); }}>
            {collapsed ? <PanelLeft className="size-4" /> : <PanelLeftClose className="size-4" />}
          </Button>
        )}
      </div>

      <nav aria-label="学习导航" className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 [@media(max-height:800px)]:space-y-1 [@media(max-height:800px)]:py-1">
        <SidebarGroups
          groups={groups}
          collapsed={collapsed}
          activeTab={activeTab}
          openGroups={openGroups}
          comingSoon={shell.comingSoonModules}
          trackName={shell.trackName}
          onToggleGroup={toggleGroup}
          onSelect={onNavigate}
        />
      </nav>
      <div className="p-3">
        <NavButton collapsed={collapsed} active={activeTab === 'SETTINGS'} onSelect={() => onNavigate('SETTINGS')}
          item={{ id: 'SETTINGS', label: '设置', icon: Settings2 }} />
      </div>
      <LearnerMonogram
        collapsed={collapsed}
        displayName={userProfile.displayName || '学习者'}
        levelBadge={resolveLevelBadge(userProfile.studyGoal) + (userProfile.conversationGoal && userProfile.studyGoal !== 'DAILY_CONVERSATION' ? ' · 交流' : '')}
        streakDays={userProfile.streakDays}
        todayGoalLabel={dailyTask.isGoalCompleted ? '今日已打卡' : '今日目标进度'}
        todayGoalPercent={todayPercent}
        onOpenProfile={() => setOpenProfileModal(true)}
        onGoToday={() => onNavigate('TODAY')}
      />

    </aside>
  );
}

export function AppSidebar({
  quizProgress: quizProgressProp,
  cardCount: cardCountProp,
  unresolvedMistakeCount: mistakeCountProp,
  planProgress: planProgressProp,
  mobileOpen = false,
  onMobileOpenChange,
}: AppSidebarProps) {
  const collapsed = usePreferencesStore((s) => s.sidebarCollapsed);
  const questionIndex = useStudySessionStore((s) => s.questionIndex);

  const { data: questions } = useQuestionsQuery();
  const { data: cards } = useCardsQuery();
  const { data: mistakes } = useMistakesQuery();
  const { data: dailyPlan } = useDailyPlanQuery();

  const nowIso = new Date().toISOString();
  // 未知留白：加载中/读取失败不断言 0 或 1/1，角标无计数时留白（R11 矩阵项）
  const dueCardCount = cards ? cards.filter((c) => !c.dueAt || c.dueAt <= nowIso).length : undefined;
  const unresolvedMistakeCount =
    mistakeCountProp ?? (mistakes ? mistakes.filter((m) => !m.isResolved).length : undefined);
  const quizProgress =
    quizProgressProp ??
    (questions ? `${Math.min(questionIndex + 1, questions.length)}/${questions.length}` : undefined);
  const cardCount = cardCountProp ?? dueCardCount;
  const planProgress = planProgressProp ?? (dailyPlan
    ? `${dailyPlan.completedCount}/${dailyPlan.totalCount}`
    : undefined);

  const navigate = (tab: NavigationTab) => {
    useStudySessionStore.getState().setActiveTab(tab);
    onMobileOpenChange?.(false);
  };

  // 窄窗口抽屉关闭后把焦点还给汉堡菜单（若仍在视口内），保证键盘用户不丢失位置。
  const prevMobileOpen = useRef(mobileOpen);
  useEffect(() => {
    if (prevMobileOpen.current && !mobileOpen) {
      const trigger = document.querySelector<HTMLButtonElement>('[aria-label="打开导航"]');
      trigger?.focus({ preventScroll: true });
    }
    prevMobileOpen.current = mobileOpen;
  }, [mobileOpen]);

  return (
    <>
      <div className="hidden md:flex h-full sticky top-0 z-30 shrink-0">
        <SidebarBody
          collapsed={collapsed}
          quizProgress={quizProgress}
          cardCount={cardCount}
          unresolvedMistakeCount={unresolvedMistakeCount}
          planProgress={planProgress}
          onNavigate={navigate}
          showDesktopCollapse
        />
      </div>

      {/* 窄窗口导航抽屉：Base UI Sheet 提供 Focus Trap 与 Escape，替代裸遮罩拼装 */}
      <Sheet open={mobileOpen} onOpenChange={(open) => { if (!open) onMobileOpenChange?.(false); }}>
        <SheetContent
          side="left"
          showClose={false}
          className="w-[14.5rem] max-w-[85vw] p-0 gap-0 border-0 bg-surface-coal dark:bg-surface-coal"
          aria-label="导航菜单"
        >
          <SheetTitle className="sr-only">导航菜单</SheetTitle>
          <SidebarBody
            collapsed={false}
            quizProgress={quizProgress}
            cardCount={cardCount}
            unresolvedMistakeCount={unresolvedMistakeCount}
            planProgress={planProgress}
            onNavigate={navigate}
          />
        </SheetContent>
      </Sheet>
    </>
  );
}
