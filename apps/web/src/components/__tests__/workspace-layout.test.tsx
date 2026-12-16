import { expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { SIDEBAR_NAV_GROUPS } from '../../config/sidebar-nav.js';
import { LEARNING_SHELL_CONFIGS } from '../../learning/learning-shell.js';
import { ResizableSplitPane } from '../ui/resizable-split-pane.js';

it('每种语言的所有可用页面各有一个导航入口，听力默认可达', () => {
  expect(SIDEBAR_NAV_GROUPS.map(g => g.label)).toEqual(['今天', '学习', '复习', '学情']);
  for (const shell of Object.values(LEARNING_SHELL_CONFIGS)) {
    const items = SIDEBAR_NAV_GROUPS.filter(g => g.defaultOpen).flatMap(g => g.items)
      .filter(item => (!item.tracks || item.tracks.includes(shell.track)) && shell.allowedTabs.includes(item.id));
    expect(items.map(i => i.id).sort()).toEqual([...shell.allowedTabs].sort());
  }
});

it('切换单双栏只调整布局，每篇文章和答题草稿只挂载一次', () => {
  const html = renderToStaticMarkup(<ResizableSplitPane ratio={0.52} onRatioChange={() => {}}
    left={<article>阅读材料</article>} right={<textarea aria-label="作答草稿" />} />);
  expect(html.match(/阅读材料/g)).toHaveLength(1);
  expect(html.match(/作答草稿/g)).toHaveLength(1);
  expect(html).toContain('aria-valuenow="52"');
});
