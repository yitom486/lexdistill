import { expect, it } from 'bun:test';
import { act, setupDom } from '../toc/__tests__/dom-setup.js';

it('题目导师仅在档案就绪且快照匹配时恢复，切换语种后立即卸载', async () => {
  if (process.env['LEX_SCOPE_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', '--path-ignore-patterns', '**/dist/**', import.meta.path], {
      env: { ...process.env, LEX_SCOPE_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const { useStudySessionStore: session } = await import('../../stores/useStudySessionStore.js');
  const { usePreferencesStore: prefs } = await import('../../stores/usePreferencesStore.js');
  const { useUserProfileStore: users } = await import('../../stores/useUserProfileStore.js');
  const { useQuestionTutorContext, useTutorQuestionBoundary } = await import('../../hooks/useQuestionTutorContext.js');
  const exercise = { questionText: 'Which flower?', correctAnswer: 'Iris', skillTag: 'flower', explanation: 'A plant.' };
  const profile = users.getState().profile;
  const seen: string[] = [];
  function Probe() {
    const context = useQuestionTutorContext();
    if (context) seen.push(users.getState().profile.targetLanguage);
    return <output>{context?.questionText}</output>;
  }
  try {
    session.getState().openTutor(exercise);
    session.getState().openTutor(null);
    expect(prefs.getState().coachPanelOpen).toBe(true);
    expect(prefs.getState().tutorDrawerOpen).toBe(true);
    session.getState().closePanel('free');
    expect(prefs.getState().coachPanelOpen).toBe(false);
    expect(prefs.getState().tutorDrawerOpen).toBe(true);
    const snapshot = prefs.getState().tutorContextSnapshot;
    expect(snapshot?.scope).toEqual({ userId: profile.userId, language: profile.targetLanguage });
    session.setState({ isTutorOpen: false, tutorContext: null });
    await act(async () => dom.root.render(<Probe />));
    expect(seen).toHaveLength(0);
    await act(async () => users.setState({ profileLoaded: true }));
    expect(session.getState().isTutorOpen).toBe(true);
    expect(seen).toContain('en');
    await act(async () => users.setState({ profile: { ...profile, targetLanguage: 'ko' } }));
    expect(seen).not.toContain('ko');
    expect(session.getState().isTutorOpen).toBe(false);
    expect(prefs.getState().tutorContextSnapshot).toEqual(snapshot);

    await act(async () => dom.root.render(null));
    users.setState({ profile: { ...profile, userId: 'another' } });
    for (const value of [snapshot, exercise]) {
      prefs.setState({ tutorDrawerOpen: true, tutorContextSnapshot: value });
      await act(async () => dom.root.render(<Probe />));
      expect(session.getState().isTutorOpen).toBe(false);
      expect(prefs.getState().tutorContextSnapshot).toEqual(value);
      await act(async () => dom.root.render(null));
    }
    function Question({ id }: { id: string }) {
      useTutorQuestionBoundary(id);
      return null;
    }
    await act(async () => dom.root.render(<Question id="old" />));
    await act(async () => {
      session.getState().openTutor({ ...exercise, id: 'old' });
      session.getState().openTutor(null);
    });
    expect(prefs.getState().tutorDrawerOpen).toBe(true);
    await act(async () => dom.root.render(<Question id="new" />));
    expect(prefs.getState().tutorDrawerOpen).toBe(false);
    expect(session.getState().tutorContext).toBeNull();
    expect(prefs.getState().coachPanelOpen).toBe(true);
    const { useAppPanelResize } = await import('../../hooks/useAppPanelResize.js');
    function Panels() {
      const { coach, tutor } = useAppPanelResize();
      return <><div {...coach.handle} /><div {...tutor.handle} /></>;
    }
    prefs.setState({ coachPanelWidthPx: 920, tutorPanelWidthPx: 920 });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    await act(async () => dom.root.render(<Panels />));
    const handles = document.querySelectorAll('[aria-valuenow]');
    expect(handles.length).toBe(2);
    for (const handle of handles) {
      expect(handle.getAttribute('aria-valuenow')).toBe('504');
      await act(async () => {
        handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      expect(handle.getAttribute('aria-valuenow')).toBe('480');
    }
    expect(prefs.getState().coachPanelWidthPx).toBe(480);
    expect(prefs.getState().tutorPanelWidthPx).toBe(480);
  } finally {
    dom.teardown();
  }
}, 15000);
