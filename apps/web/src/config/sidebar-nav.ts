/**
 * 侧栏导航静态配置（用户视角的单一入口，不再设“资料 AST”第二套树）。
 * 运行时 badge 由 AppSidebar 注入，勿在 TSX 内再写死菜单树。
 */
import type { NavigationTab } from '../stores/useStudySessionStore.js';
import type { LearningShellConfig, TrackLanguage } from '../learning/learning-shell.js';

/** 角标：仅允许动态业务量化指标；静态调试文案已在 Phase 2 清扫 */
export type SidebarBadgeSpec =
  | { kind: 'quizProgress' }
  | { kind: 'cardCount' }
  | { kind: 'mistakeCount' }
  | { kind: 'planProgress' };

export type SidebarIconKey =
  | 'Zap'
  | 'Layers'
  | 'BookOpen'
  | 'Headphones'
  | 'Mic'
  | 'AlertTriangle'
  | 'TrendingUp'
  | 'Newspaper'
  | 'PenLine'
  | 'User'
  | 'Flame'
  | 'Sparkles'
  | 'CalendarCheck'
  | 'ClipboardList';

export interface SidebarNavItemDef {
  id: NavigationTab;
  label: string;
  icon: SidebarIconKey;
  badge?: SidebarBadgeSpec | undefined;
  /** 限定可见轨道；缺省时全轨道通用 */
  tracks?: TrackLanguage[] | undefined;
}

export interface SidebarNavGroupDef {
  id: string;
  label: string;
  /** 默认是否展开 */
  defaultOpen: boolean;
  items: SidebarNavItemDef[];
}

// 分组、标题和面包屑共用页面定义。可见性仍由语种能力表决定。
export const SIDEBAR_NAV_GROUPS: SidebarNavGroupDef[] = [
  {
    id: 'today', label: '今天', defaultOpen: true,
    items: [
      { id: 'TODAY', label: '今日学习', icon: 'CalendarCheck', badge: { kind: 'planProgress' } },
      { id: 'PRACTICE_PLAN', label: '练习计划', icon: 'ClipboardList' },
    ],
  },
  {
    id: 'study', label: '学习', defaultOpen: true,
    items: [
      { id: 'QUIZ', label: '自适应做题', icon: 'Zap', badge: { kind: 'quizProgress' } },
      { id: 'ASSESSMENT', label: '题库与测验', icon: 'ClipboardList' },
      { id: 'GENERATION', label: 'AI 出题', icon: 'Sparkles' },
      { id: 'READING', label: '阅读理解', icon: 'Newspaper' },
      { id: 'WRITING', label: '写作翻译', icon: 'PenLine' },
      { id: 'SHADOWING', label: '精听与听写', icon: 'Headphones' },
      { id: 'TEXTBOOK', label: '教材精读', icon: 'BookOpen', tracks: ['ja'] },
      { id: 'KANA', label: '五十音工作室', icon: 'Sparkles', tracks: ['ja'] },
      { id: 'HANGUL', label: '谚文工作室', icon: 'Sparkles', tracks: ['ko'] },
      { id: 'PITCH', label: '声调练习', icon: 'Mic', tracks: ['ja'] },
    ],
  },
  {
    id: 'review', label: '复习', defaultOpen: true,
    items: [
      { id: 'CARDS', label: '生词闪卡', icon: 'Layers', badge: { kind: 'cardCount' } },
      { id: 'MISTAKES', label: '错题本', icon: 'AlertTriangle', badge: { kind: 'mistakeCount' } },
    ],
  },
  {
    id: 'insights', label: '学情', defaultOpen: true,
    items: [{ id: 'RADAR', label: '我的学情', icon: 'TrendingUp' }],
  },
];

export function visibleSidebarGroups(shell: LearningShellConfig) {
  return SIDEBAR_NAV_GROUPS.map(group => ({
    ...group,
    items: group.items.filter(item => (!item.tracks || item.tracks.includes(shell.track)) && shell.allowedTabs.includes(item.id)),
  })).filter(group => group.items.length > 0);
}

export interface SidebarRuntimeCounts {
  quizProgress?: string | undefined;
  cardCount?: number | undefined;
  unresolvedMistakeCount?: number | undefined;
  planProgress?: string | undefined;
}

export function resolveSidebarBadge(
  spec: SidebarBadgeSpec | undefined,
  runtime: SidebarRuntimeCounts
): string | undefined {
  if (!spec) return undefined;
  switch (spec.kind) {
    case 'quizProgress':
      return runtime.quizProgress;
    case 'cardCount':
      return runtime.cardCount !== undefined ? String(runtime.cardCount) : undefined;
    case 'mistakeCount':
      return runtime.unresolvedMistakeCount !== undefined
        ? String(runtime.unresolvedMistakeCount)
        : undefined;
    case 'planProgress':
      return runtime.planProgress;
    default:
      return undefined;
  }
}

/** 由配置生成折叠区初始 open map */
export function buildSidebarOpenState(): Record<string, boolean> {
  const state: Record<string, boolean> = {};
  for (const g of SIDEBAR_NAV_GROUPS) {
    state[g.id] = g.defaultOpen;
  }
  return state;
}
