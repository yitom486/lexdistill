import { expect, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../../toc/__tests__/dom-setup.js';

test('automatic updates share the check and require explicit full download after patch failure', async () => {
  const dom = await setupDom(true);
  const client = new QueryClient();
  const calls: string[] = [];
  const offer = { version: '3.0.0', notes: '', kind: 'delta', bytes: 1024, fullBytes: 32768 };
  Object.assign(window, { __TAURI__: { core: {
    invoke: async (cmd: string, args?: { full?: boolean; enabled?: boolean }) => {
      calls.push([cmd, args?.full ?? args?.enabled].join('/'));
      if (cmd === 'check_app_update') return offer;
      if (cmd === 'prepare_app_update') {
        if (!args?.full) throw new Error('补丁已损坏');
        return { ...offer, kind: 'cached', bytes: 0 };
      }
      return null;
    },
  } } });
  const { usePreferencesStore } = await import('../../../stores/usePreferencesStore.js');
  const original = usePreferencesStore.getState().autoUpdate;
  const { useAutomaticUpdates } = await import('../../../hooks/useAppUpdates.js');
  const { SettingsAppUpdateCard } = await import('../SettingsAppUpdateCard.js');
  function Root() {
    useAutomaticUpdates();
    return <SettingsAppUpdateCard />;
  }
  const until = async (match: () => boolean) => {
    for (let i = 0; i < 100 && !match(); i++) await act(async () => { await Bun.sleep(10); });
    expect(match()).toBe(true);
  };
  try {
    usePreferencesStore.setState({ autoUpdate: true });
    await act(async () => dom.root.render(<QueryClientProvider client={client}><Root /></QueryClientProvider>));
    await until(() => !!dom.container.textContent?.includes('补丁已损坏'));
    expect(calls.filter(c => c.startsWith('check_'))).toHaveLength(1);
    expect(calls.filter(c => c.startsWith('prepare_'))).toEqual(['prepare_app_update/false']);
    const button = (text: string) => Array.from(dom.container.querySelectorAll('button'))
      .find(b => b.textContent?.includes(text))!;
    await act(async () => button('改用完整包').click());
    await until(() => !!button('安装并重启'));
    expect(calls).toContain('prepare_app_update/true');
    expect(calls.some(c => c.startsWith('install_app_update'))).toBe(false);
    await act(async () => dom.container.querySelector<HTMLElement>('[role="switch"]')!.click());
    await until(() => calls.includes('set_install_on_close/false'));
    expect(usePreferencesStore.getState().autoUpdate).toBe(false);
  } finally {
    dom.teardown();
    client.clear();
    usePreferencesStore.setState({ autoUpdate: original });
  }
});
