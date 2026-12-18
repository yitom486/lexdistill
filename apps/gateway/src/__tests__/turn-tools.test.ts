import { describe, expect, it } from 'bun:test';
import { resolveSessionTools } from '../runtime/router/tool-catalog.js';

describe('resolveSessionTools', () => {
  it('主聊的读工具固定，任何语种的提示词都不能给 Code Mode 加写权限', () => {
    const baseline = resolveSessionTools({ userPrompt: '' });
    for (const name of ['learning.content','learning.plan','learning.curriculum',
      'learning.library','dictionary.lookup','mistakes.list','flashcards.due','flashcards.render']) {
      expect(baseline).toContain(name);
    }
    for (const userPrompt of ['请不要收藏，别推送到 Anki', 'Save this card', '復習を記録して',
      '丢弃草稿，然后确认入库', '收藏并推送到Anki', '我会了，标为已会', '保存讲解']) {
      expect(resolveSessionTools({ userPrompt })).toEqual(baseline);
    }
    for (const intent of ['GRADE', 'REVIEW_MISTAKES']) {
      const tools = resolveSessionTools({ intent, userPrompt: '复习错题并标为已会' });
      expect(tools).toContain('mistakes.list');
      expect(tools).not.toContain('mistakes.resolve');
    }
  });

  it('去重保序；未知意图回退教练基线', () => {
    const tools = resolveSessionTools({ intent: 'SOME_FUTURE_INTENT', userPrompt: '查词什麼意思' });
    expect(new Set(tools).size).toBe(tools.length);
    expect(tools.includes('mistakes.list')).toBe(true);
    expect(tools.indexOf('learning.content') < tools.indexOf('mistakes.list')).toBe(true);
  });

  it('主聊默认给词汇读依据；写工具仍需明示', () => {
    const generate = resolveSessionTools({ intent: 'FREE_COACH', userPrompt: '请为「学校」生成AI讲解并保存讲解' });
    expect(generate.includes('vocabulary.learning.context')).toBe(true);
    expect(generate.includes('vocabulary.learning.submit')).toBe(false);
    const plain = resolveSessionTools({ intent: 'FREE_COACH', userPrompt: '随便聊聊' });
    expect(plain.includes('vocabulary.learning.context')).toBe(true);
    expect(plain.includes('vocabulary.learning.submit')).toBe(false);
  });
});

const RETIRED_TOC_TOOL_NAMES = [
  'toc_draft_replace_all',
  'toc_draft_add_entry',
  'toc_draft_update_entry',
  'toc_draft_remove_entry',
] as const;

describe('P3.5 目录工具隔离：当前主 lane 不声明已下线目录工具', () => {
  it('全意图 × 目录相关提示词都不含 toc_draft 命名空间', () => {
    const intents = ['FREE_COACH', 'EXPLAIN', 'GENERATE_QUIZ', 'GRADE', 'REVIEW_MISTAKES', 'SOME_FUTURE_INTENT', ''];
    const prompts = [
      '随便聊聊',
      '帮我看看这本书的目录',
      '审核一下目录草稿',
      ...RETIRED_TOC_TOOL_NAMES,
      '把目录导出来',
      '第1課 12',
    ];
    for (const intent of intents) {
      for (const userPrompt of prompts) {
        const tools = resolveSessionTools({ intent, userPrompt });
        expect(tools.filter((name) => name.startsWith('toc_draft_'))).toEqual([]);
        for (const name of RETIRED_TOC_TOOL_NAMES) expect(tools.includes(name)).toBe(false);
      }
    }
  });
});
