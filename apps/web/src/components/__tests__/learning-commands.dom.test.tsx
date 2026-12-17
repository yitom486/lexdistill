import { expect, it } from 'bun:test';
import { act, setupDom } from '../toc/__tests__/dom-setup.js';

it('指令面板与语种、快捷键同步，输入与弹窗不误跳转', async () => {
  if (process.env['LEX_COMMANDS_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_COMMANDS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const { document: doc, KeyboardEvent } = dom.dom.window;
  const { useCommandActions } = await import('../../hooks/useCommandActions.js');
  const { CommandPalette } = await import('../CommandPalette.js');
  const { useStudySessionStore: store } = await import('../../stores/useStudySessionStore.js');
  const { useUserProfileStore: users } = await import('../../stores/useUserProfileStore.js');
  const state = store.getState;
  function Host() {
    const actions = useCommandActions(2);
    const open = store(s => s.isCommandOpen);
    return <>
      <textarea />
      <CommandPalette isOpen={open} onClose={() => state().setIsCommandOpen(false)} actions={actions} />
    </>;
  }
  async function press(key: string, options: KeyboardEventInit, target: Element = doc.body) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    await act(async () => { target.dispatchEvent(event); });
    return event.defaultPrevented;
  }
  const alt = { altKey: true, code: 'Digit3' };
  try {
    await act(async () => dom.root.render(<Host />));
    expect(await press('3', alt)).toBe(true);
    expect(state().activeTab).toBe('READING');
    await act(async () => state().setActiveTab('TODAY'));
    expect(await press('3', alt, doc.querySelector('textarea')!)).toBe(false);
    for (const extra of [{ repeat: true }, { isComposing: true }, { ctrlKey: true }, { shiftKey: true }]) {
      expect(await press('3', { ...alt, ...extra })).toBe(false);
    }
    const dialog = doc.createElement('div');
    dialog.setAttribute('role', 'dialog');
    doc.body.append(dialog);
    expect(await press('3', alt, dialog)).toBe(false);
    expect(await press('k', { ctrlKey: true }, dialog)).toBe(false);
    expect(state().activeTab).toBe('TODAY');
    // 关闭自由导师后仍保留整个面板，包括内部的列表。隐藏层不应全局吞键。
    dialog.setAttribute('aria-hidden', 'true');
    dialog.setAttribute('inert', '');
    const list = doc.createElement('div');
    list.setAttribute('role', 'listbox');
    dialog.append(list);
    expect(await press('3', alt)).toBe(true);
    expect(state().activeTab).toBe('READING');
    const modal = doc.createElement('div');
    modal.setAttribute('role', 'alertdialog');
    doc.body.append(modal);
    expect(await press('k', { ctrlKey: true })).toBe(false);
    modal.remove();
    expect(await press('k', { ctrlKey: true })).toBe(true);
    expect(state().isCommandOpen).toBe(true);
    await act(async () => state().setIsCommandOpen(false));
    dialog.remove();
    expect(await press('k', { ctrlKey: true })).toBe(true);
    const input = doc.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    expect(input).not.toBeNull();
    expect(doc.body.textContent).toContain('Alt+7');
    expect(doc.body.textContent).not.toContain('Tab 0');
    expect(doc.body.textContent).not.toContain('教材精读');
    expect(doc.body.textContent).not.toContain('声调练习');
    expect(await press('3', alt, input)).toBe(false);
    await press('Enter', { isComposing: true }, input);
    expect(state().isCommandOpen).toBe(true);
    const setQuery = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(dom.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new dom.dom.window.Event('input', { bubbles: true }));
    });
    await setQuery('学习历史');
    await press('Enter', {}, input);
    expect(state().activeTab).toBe('RADAR');
    expect(state().isCommandOpen).toBe(false);
    await act(async () => users.setState(s => ({ profile: { ...s.profile, targetLanguage: 'ja' } })));
    await press('k', { metaKey: true });
    expect(doc.body.textContent).toContain('教材精读');
    expect(doc.body.textContent).toContain('声调练习');
    const search = doc.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    await press('ArrowDown', {}, search);
    await press('Enter', {}, search);
    expect(state().activeTab).toBe('PRACTICE_PLAN');
    await act(async () => dom.root.render(null));
    expect(await press('3', alt)).toBe(false);
  } finally {
    dom.teardown();
  }
}, 15000);
