import { afterEach, beforeEach, expect, it } from 'bun:test';
import { useUserProfileStore } from '../useUserProfileStore.js';
import { findStudyGoalOption } from '../../config/learner-profile-options.js';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = Object.assign(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const patch = JSON.parse(String(init?.body));
    const profile = useUserProfileStore.getState().profile;
    const targetLanguage = patch.targetLanguage ?? profile.targetLanguage;
    const studyGoal = patch.studyGoal ?? (targetLanguage === 'ko' ? 'TOPIK_I' : profile.studyGoal);
    return Response.json({ ...profile, ...patch, targetLanguage, studyGoal });
  }, { preconnect: originalFetch.preconnect });
  useUserProfileStore.setState({
    profile: {
      ...useUserProfileStore.getState().profile,
      targetLanguage: 'en',
      studyGoal: 'CET6',
    },
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

it('改备考目标即改语言（不会留下跨语言的目标）', async () => {
  await useUserProfileStore.getState().updateProfile({ studyGoal: 'JLPT_N2' });
  const profile = useUserProfileStore.getState().profile;
  expect(profile.targetLanguage).toBe('ja');
  expect(profile.studyGoal).toBe('JLPT_N2');
  expect(useUserProfileStore.getState().dailyTask.language).toBe('ja');
});

it('只改语言时，使用网关返回的语种目标', async () => {
  await useUserProfileStore.getState().updateProfile({ targetLanguage: 'ko' });
  const profile = useUserProfileStore.getState().profile;
  expect(profile.targetLanguage).toBe('ko');
  expect(findStudyGoalOption(profile.studyGoal)?.lang).toBe('ko');
});

it('同语言内换目标不动语言', async () => {
  await useUserProfileStore.getState().updateProfile({ studyGoal: 'CET4' });
  const profile = useUserProfileStore.getState().profile;
  expect(profile.targetLanguage).toBe('en');
  expect(profile.studyGoal).toBe('CET4');
});

it('只改无关字段时语言与目标都不动', async () => {
  await useUserProfileStore.getState().updateProfile({ displayName: '学员_b_01' });
  const profile = useUserProfileStore.getState().profile;
  expect(profile.targetLanguage).toBe('en');
  expect(profile.studyGoal).toBe('CET6');
});

it('语言切换只提交目标语种，使用已有档案和配额，绝不复制其他语种进度', async () => {
  const store = useUserProfileStore;
  store.setState({ dailyTask: { ...store.getState().dailyTask, quizzesCount: 6 } });
  let sent: unknown;
  globalThis.fetch = Object.assign(async (_url: RequestInfo | URL, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return Response.json({ ...store.getState().profile, targetLanguage: 'ja', studyGoal: 'JLPT_N1',
      conversationGoal: true, dailyGoalCards: 22, examDate: null, examTargetScore: null });
  }, { preconnect: originalFetch.preconnect });
  expect(await store.getState().updateProfile({ targetLanguage: 'ja' })).toBe(true);
  expect(sent).toEqual({ targetLanguage: 'ja' });
  expect(store.getState().profile.studyGoal).toBe('JLPT_N1');
  expect(store.getState().dailyTask).toMatchObject({ language: 'ja', quizzesCount: 0, dailyGoalCards: 22 });
});

it('保存失败和空回执都保留当前档案', async () => {
  const before = useUserProfileStore.getState().profile;
  for (const status of [500, 200]) {
    globalThis.fetch = Object.assign(async () => Response.json({}, { status }), { preconnect: originalFetch.preconnect });
    expect(await useUserProfileStore.getState().updateProfile({ studyGoal: 'IELTS' })).toBe(false);
    expect(useUserProfileStore.getState().profile).toEqual(before);
  }
});
