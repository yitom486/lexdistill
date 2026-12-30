import {
  ArrowLeft, BookA, BookMarked, BookOpen, CalendarCheck, ChartNoAxesCombined, CircleAlert, ClipboardCheck,
  FileClock, Files, GraduationCap, History, Layers, Library, ListChecks, ListOrdered, NotebookPen,
  PanelLeftClose, PanelLeftOpen, Radar, Search, Settings2, Sparkles, SquarePen, Waypoints,
} from 'lucide-react';
import { usePreferencesStore } from '../../stores/usePreferencesStore.js';
import { Button } from '../ui/button.js';

const groups = [
  ['学习', [
    ['review', '本地复习', Layers],
    ['plan', '今日计划', CalendarCheck],
    ['curriculum', '本地课程', GraduationCap],
    ['textbooks', '本地教材', Library],
    ['reading', '阅读练习', BookOpen],
  ]],
  ['词汇', [
    ['vocabulary', '词汇库', BookA],
    ['wordlists', '单词表', ListOrdered],
    ['drafts', '生词草稿', NotebookPen],
    ['packages', '词典包与查词', Search],
    ['searches', '最近查词', History],
    ['terms', '相遇词', Waypoints],
  ]],
  ['练习', [
    ['practice', '练习队列', ListChecks],
    ['plans', '练习计划', SquarePen],
    ['mistakes', '错题本', CircleAlert],
    ['questions', '本地题库', Files],
    ['assessments', '测评题库', ClipboardCheck],
    ['generation', '出题历史', Sparkles],
    ['evidence', '练习记录', FileClock],
  ]],
  ['学情', [
    ['skills', '技能画像', Radar],
    ['analysis', '学习分析', ChartNoAxesCombined],
    ['history', '学习历史', BookMarked],
  ]],
] as const;

export type StudyPanel = typeof groups[number][1][number][0] | 'speech' | 'anki';

export function NavigationToggle() {
  const compact = usePreferencesStore(s => s.compactNavigation);
  const toggle = usePreferencesStore(s => s.toggleNavigation);
  const label = compact ? '展开导航' : '收起导航';
  const Icon = compact ? PanelLeftOpen : PanelLeftClose;
  return (
    <Button className="hidden lg:inline-flex" variant="ghost" size="icon" aria-label={label}
      title={label} aria-expanded={!compact} onClick={toggle}>
      <Icon className="size-[18px]" />
    </Button>
  );
}

export function StudyNavigation({ panel, select, busy, settings, name, onReturn }: {
  panel: StudyPanel;
  select: (panel: StudyPanel) => void;
  busy: boolean;
  settings: () => void;
  name: string;
  onReturn?: (() => void) | undefined;
}) {
  const compact = usePreferencesStore(s => s.compactNavigation);
  const labelClass = compact ? 'sr-only' : 'max-lg:sr-only';
  const row = `w-full gap-3 rounded-lg text-sm font-medium ${compact ? 'px-0' : 'max-lg:px-0 lg:justify-start lg:px-3'}`;
  return (
    <aside className={`relative flex w-16 shrink-0 flex-col border-r border-line-hairline bg-surface ${compact ? '' : 'lg:w-47'}`}>
      <nav aria-label="学习导航" className="relative min-h-0 flex-1 space-y-5 overflow-y-auto px-2.5 py-4">
        {groups.map(([title, entries]) => (
          <section key={title} aria-label={title} className="space-y-0.5">
            <h2 className={`mb-2 px-3 text-xs font-medium tracking-widest text-ink-muted ${labelClass}`}>{title}</h2>
            {entries.map(([id, label, Icon]) => (
              <Button key={id} variant="ghost" title={label} aria-current={panel === id ? 'page' : undefined}
                className={`${row} h-8.5 aria-[current=page]:bg-selection aria-[current=page]:font-semibold aria-[current=page]:text-selection-ink`}
                onClick={() => select(id)}>
                <Icon className="size-4" aria-hidden />
                <span className={labelClass}>{label}</span>
              </Button>
            ))}
          </section>
        ))}
      </nav>
      <div className="border-t border-line-hairline p-2.5">
        <p className={`truncate px-3 pt-1 pb-2 text-sm font-semibold ${labelClass}`} title={name}>{name}</p>
        <Button variant="ghost" className={row} disabled={busy} onClick={settings} title="学习设置">
          <Settings2 className="size-4" /><span className={labelClass}>学习设置</span>
        </Button>
        {onReturn && <Button variant="ghost" className={row} disabled={busy} onClick={onReturn} title="返回连接页">
          <ArrowLeft className="size-4" /><span className={labelClass}>返回连接页</span>
        </Button>}
      </div>
    </aside>
  );
}
