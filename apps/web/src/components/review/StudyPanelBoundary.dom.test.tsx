import { expect, it } from 'bun:test';
import { lazy, type ReactNode } from 'react';
import { act, setupDom } from '../toc/__tests__/dom-setup.js';
import { StudyPanelBoundary } from './StudyPanelBoundary.js';

it('切换学习面板立即移除旧内容，迟到的阅读器不能覆盖新选择', async () => {
  const dom = await setupDom(true);
  const gate = Promise.withResolvers<void>();
  const Reader = lazy(async () => {
    await gate.promise;
    return { default: () => <p>阅读正文</p> };
  });
  const render = (selection: string, child: ReactNode) => act(async () => {
    dom.root.render(<StudyPanelBoundary selection={selection} message="正在读取">
      {child}
    </StudyPanelBoundary>);
  });
  try {
    await render('review', <button>评分</button>);
    await render('book', <Reader />);
    expect(dom.container.textContent).toBe('正在读取');
    expect(dom.container.querySelector('button')).toBeNull();
    await render('dictionary', <p>查词</p>);
    await act(async () => { gate.resolve(); await gate.promise; });
    expect(dom.container.textContent).toBe('查词');
    await render('book', <Reader />);
    expect(dom.container.textContent).toBe('阅读正文');
  } finally {
    await act(async () => dom.root.unmount());
    dom.teardown();
  }
});
