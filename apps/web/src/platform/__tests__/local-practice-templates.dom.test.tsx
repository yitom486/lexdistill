import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { PracticePlanTemplateSchema, type PracticePlanTemplate } from '@lexdistill/protocol';

it('离线管理练习模板，失败可重试，删除前核对模板', async () => {
  if (process.env['LEX_TEMPLATE_WRITE_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_TEMPLATE_WRITE_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  const http: string[] = [];
  const now = '2026-12-12T12:00:00.000Z';
  const language = 'ja';
  let rows: PracticePlanTemplate[] = [];
  const actions: string[] = [];
  const copies: string[] = [];
  let saves = 0;
  const invoke = async (name: string, args: { language: string; change?: {
    kind: string; previous?: PracticePlanTemplate; template?: PracticePlanTemplate; enabled?: boolean; id?: string;
  } }) => {
    expect(args.language).toBe(language);
    const reply = (data: unknown) => ({ userId, language, data });
    if (name === 'local_practice_templates') return reply(rows);
    if (name === 'local_practice_proposal') return {
      operation:'studyProposal',userId,language,suggestedName:'日语智能建议计划',
      blocks:[{id:'blk-1',kind:'VOCAB_NEW',count:10,difficulty:2,gradingMode:'AUTO_IMMEDIATE',vocabularySource:'TOPIC_WORDS'}],
    };
    if (name === 'local_practice_runs') return reply([]);
    expect(name).toBe('local_change_practice_template');
    const change = args.change!;
    actions.push(change.kind);
    if (change.kind === 'save') {
      const input = PracticePlanTemplateSchema.parse(change.template);
      expect(input.language).toBe(language);
      expect(input.userId).toBe(userId);
      if (++saves === 1) return reply({ ...input, revision: 1, userId: 'other' });
      if (saves === 2) expect(input.revision).toBe(0);
      else expect(change.previous).toEqual(rows[0]!);
      const saved = { ...input, revision: input.revision + 1, createdAt: now, updatedAt: now };
      rows = [saved, ...rows.filter(t => t.id !== input.id)];
      return reply(saved);
    }
    const previous = change.previous!;
    expect(previous).toEqual(rows.find(t => t.id === previous.id)!);
    if (change.kind === 'copy') {
      copies.push(change.id!);
      const copy = { ...previous, id: change.id!, name: previous.name + '（副本）', revision: 1, enabled: false,
        blocks: previous.blocks.map((b, i) => ({ ...b, id: 'new' + i })) };
      if (copies.length === 1) {
        rows = [...rows, copy];
        throw new Error('未收到复制回执');
      }
      return reply(copy);
    }
    if (change.kind === 'toggle') {
      const updated = { ...previous, enabled: change.enabled! };
      rows = rows.map(t => t.id === previous.id ? updated : t);
      return reply(updated);
    }
    expect(change.kind).toBe('delete');
    rows = rows.filter(t => t.id !== previous.id);
    return reply({ id: previous.id, deleted: true });
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 140 && !test(); i++) await act(async () => { await Bun.sleep(12); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (text: string) => wait(() => !!doc.body.textContent?.includes(text));
  const click = async (text: string) => {
    const b = [...doc.querySelectorAll('button')].find(el => el.textContent?.trim().startsWith(text));
    expect(b, text).toBeDefined();
    await act(async () => b!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0]) => {
      http.push(String(url));
      throw new Error('离线管理模板不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { default: LocalPracticePlans } = await import('../../components/review/LocalPracticePlans.js');
    await act(async () => dom.root.render(<QueryClientProvider client={client}>
      <LocalPracticePlans userId={userId} language={language} />
    </QueryClientProvider>));
    const action = async (label: string) => {
      const el = doc.querySelector<HTMLElement>('[aria-label="' + label + '"]');
      expect(el, label).toBeTruthy();
      await act(async () => el!.click());
    };
    await see('综合学习');
    expect(doc.body.textContent).not.toContain('AI 建议');
    await click('学习建议');
    await wait(() => doc.querySelector<HTMLInputElement>('input[aria-label="模板名称"]')?.value === '日语智能建议计划');
    expect(actions).toEqual([]);
    await click('取消');
    await wait(()=>!doc.querySelector('input[aria-label="模板名称"]'));
    expect(actions).toEqual([]);
    await click('综合学习');
    await see('保存模板');
    await click('保存模板');
    await see('模板回执');
    await click('保存模板');
    await see('版本 1');
    const title = '日语综合学习';
    await action('编辑模板 ' + title);
    await see('编辑练习计划');
    await click('保存模板');
    await see('版本 2');
    await action('复制模板 ' + title);
    await see('未收到复制回执');
    await action('复制模板 ' + title);
    await wait(() => copies.length === 2);
    expect(copies[1]).toEqual(copies[0]);
    const copy = title + '（副本）';
    await see('已停用');
    await action('启用模板 ' + copy);
    await wait(() => !!doc.querySelector('[aria-label="停用模板 ' + copy + '"]'));
    expect(rows[1]?.revision).toBe(1);
    await action('删除模板 ' + copy);
    await see('确认删除');
    await click('取消');
    expect(rows).toHaveLength(2);
    await action('删除模板 ' + copy);
    await see('确认删除');
    await click('确认删除');
    await wait(() => !doc.body.textContent?.includes(copy));
    expect(rows).toHaveLength(1);
    expect(actions).toEqual(['save','save','save','copy','copy','toggle','delete']);
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
  }
}, 20000);
