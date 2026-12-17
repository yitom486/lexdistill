import { expect, it, mock } from 'bun:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, setupDom } from '../toc/__tests__/dom-setup.js';

it('引导等待有效档案，保留高级水平与失败草稿，确认保存后进入今天', async () => {
  if (process.env['LEX_ONBOARD_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEX_ONBOARD_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  mock.module('../../utils/audio.js', () => ({ sound: { playClick() {}, playCorrect() {} } }));
  const { OnboardingDialog } = await import('../OnboardingDialog.js');
  const { useUserProfileStore: users } = await import('../../stores/useUserProfileStore.js');
  const { usePreferencesStore: prefs } = await import('../../stores/usePreferencesStore.js');
  const { useStudySessionStore: session } = await import('../../stores/useStudySessionStore.js');
  const doc = dom.dom.window.document;
  const button = (label: string) => Array.from(doc.querySelectorAll('button')).find(b => b.textContent?.includes(label))!;
  const click = async (label: string) => act(async () => { button(label).click(); });
  const settle = () => act(async () => { await Bun.sleep(15); });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  try {
    const profile = { ...users.getState().profile, learnerLevel: 'ADVANCED' };
    let mode: 'offline' | 'get' | 'mismatch' | 'ok' = 'offline';
    const writes: unknown[] = [];
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    globalThis.fetch = (async (_url, init) => {
      if (mode === 'offline') return new Response(null, { status: 503 });
      if (init?.method !== 'POST') {
        if (String(_url).includes('lang=ko')) {
          return Response.json({ profile: { ...profile, targetLanguage: 'ko', learnerLevel: 'BEGINNER', studyGoal: 'TOPIK_I', examTargetScore: 120 } });
        }
        return Response.json({ profile });
      }
      writes.push(JSON.parse(String(init.body)));
      if (mode === 'ok') await pending;
      return Response.json({ ...profile, targetLanguage: 'ko', studyGoal: 'DAILY_CONVERSATION',
        learnerLevel: 'ADVANCED', conversationGoal: mode === 'ok' });
    }) as typeof fetch;
    session.setState({ activeTab: 'SETTINGS' });
    await users.getState().fetchProfile();
    await act(async () => dom.root.render(<QueryClientProvider client={client}><OnboardingDialog /></QueryClientProvider>));
    await settle();
    expect(doc.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    mode = 'get';
    await act(async () => users.getState().fetchProfile());
    await settle();
    expect(button('英语')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('高级')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('六级')?.getAttribute('aria-pressed')).toBe('true');
    await click('IELTS');
    await act(async () => doc.querySelector<HTMLElement>('[role=switch]')!.click());
    await click('日语');
    await settle();
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain('读取失败');
    expect(button('英语').getAttribute('aria-pressed')).toBe('true');
    await click('韩语');
    await settle();
    expect(button('认识常用词').getAttribute('aria-pressed')).toBe('true');
    expect(button('TOPIK I ')?.getAttribute('aria-pressed')).toBe('true');
    await click('日常交流');
    expect(doc.body.textContent).toContain('清除原考试目标分和日期');
    await click('英语');
    await settle();
    expect(button('IELTS')?.getAttribute('aria-pressed')).toBe('true');
    expect(doc.querySelector('[role=switch]')?.getAttribute('aria-checked')).toBe('true');
    await click('韩语');
    await settle();
    expect(button('日常交流')?.getAttribute('aria-pressed')).toBe('true');
    expect(writes).toHaveLength(0);
    await click('能理解长文');
    mode = 'mismatch';
    await click('进入今日学习');
    await settle();
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain('保存失败');
    expect(prefs.getState().onboardingCompleted).toBe(false);
    expect(button('韩语').getAttribute('aria-pressed')).toBe('true');
    expect(users.getState().profile.targetLanguage).toBe('en');
    mode = 'ok';
    await click('进入今日学习');
    await settle();
    expect(button('稍后设置').disabled).toBe(true);
    await act(async () => {
      doc.dispatchEvent(new dom.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(prefs.getState().onboardingCompleted).toBe(false);
    expect(session.getState().activeTab).toBe('SETTINGS');
    await act(async () => release());
    await settle();
    expect(writes).toEqual(Array(2).fill({ targetLanguage: 'ko', learnerLevel: 'ADVANCED', studyGoal: 'DAILY_CONVERSATION', conversationGoal: true }));
    expect(prefs.getState().onboardingCompleted).toBe(true);
    expect(session.getState().activeTab).toBe('TODAY');
    expect(doc.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    globalThis.fetch = original;
    dom.teardown();
    client.clear();
  }
}, 30000);
