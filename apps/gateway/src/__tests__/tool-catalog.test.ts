import { describe, expect, it } from 'bun:test';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import {
  BASE_TOOLS,
  TASK_TOOL_PRESETS,
  VOCABULARY_EXPLAIN_TOOLS,
  resolveSessionTools,
  resolveTaskTools,
} from '../runtime/router/tool-catalog.js';

describe('tool-catalog（中央目录）', () => {
  it('全局注册只含有消费者的会话工具与专用入口，教材章节工具留在 MCP 作用域', () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    try {
      const registry = new GatewayServer(repo).toolRegistry;
      const session = resolveSessionTools({
        intent: 'FREE_COACH',
        userPrompt: '收藏，标为已会，整理成卡片，确认入库，丢弃，推送到 Anki，导入牌组，保存讲解',
      });
      const dedicated = ['learning.submit_grade', 'library.propose_toc',
        'tutor_current_question', 'tutor_lookup_word', 'tutor_read_material'];
      expect(registry.list().map(tool => tool.name).sort()).toEqual([...session, ...dedicated].sort());
    } finally {
      repo.getRawDb().close();
    }
  });

  it('语音追问中普通否定句不会增加草稿删除工具或换掉会话', () => {
    const tools = (userPrompt: string) => resolveSessionTools({ intent: 'FREE_COACH', userPrompt });
    const baseline = tools('【原音】听英文录音，禁止使用工具。');
    expect(tools('【原音】听新的英文录音，不要其他文字或工具。')).toEqual(baseline);
    expect(tools('不要删除草稿')).not.toContain('flashcards.draft_dismiss');
    expect(tools('把这条草稿删掉')).toContain('flashcards.draft_dismiss');
  });

  it('词汇讲解任务集固定三件套，不受提示词干扰', () => {
    const tools = resolveSessionTools({ task: 'vocabulary.explain', userPrompt: '推送到Anki并收藏' });
    expect(tools).toEqual([...VOCABULARY_EXPLAIN_TOOLS]);
    expect(tools).toEqual(['vocabulary.learning.context', 'vocabulary.learning.submit', 'dictionary.lookup']);
  });

  it('多 agent 共用同一工具：dictionary.lookup 同时在基线与词汇任务集中', () => {
    expect([...BASE_TOOLS].includes('dictionary.lookup')).toBe(true);
    expect([...VOCABULARY_EXPLAIN_TOOLS].includes('dictionary.lookup')).toBe(true);
    expect(TASK_TOOL_PRESETS['vocabulary.explain']).toEqual([...VOCABULARY_EXPLAIN_TOOLS]);
  });

  it('每个意图只追加明确请求的工具，混合提示不会重复注册', () => {
    const coach = ['mistakes.list', 'flashcards.due', 'flashcards.render', 'learning.encounters', 'vocabulary.learning.context'];
    const cases = [
      ['FREE_COACH', coach],
      ['EXPLAIN', ['mistakes.list', 'flashcards.render']],
      ['GENERATE_QUIZ', ['mistakes.list']],
      ['GRADE', ['mistakes.list']],
      ['REVIEW_MISTAKES', ['mistakes.list']],
      ['SOME_FUTURE_INTENT', coach],
      ['constructor', coach],
      ['', coach],
    ] as const;
    for (const [intent, reads] of cases) {
      const base = [...BASE_TOOLS, ...reads];
      expect(resolveSessionTools({ intent, userPrompt: '随便聊聊' })).toEqual(base);
      expect(resolveSessionTools({ intent, userPrompt: '收藏这个生词并标为已会' }))
        .toEqual([...base, 'flashcards.collect', 'mistakes.resolve']);
      const anki = resolveSessionTools({ intent, userPrompt: '导入我的Anki牌组' });
      expect(anki).toEqual([...new Set([...base, 'flashcards.anki_push', 'flashcards.render', 'flashcards.apkg_analyze'])]);
      const explain = resolveSessionTools({ intent, userPrompt: '生成AI讲解并保存讲解' });
      expect(explain).toEqual([...new Set([...base, 'vocabulary.learning.context', 'vocabulary.learning.submit'])]);
    }
  });

  it('主聊默认给词汇读依据、不给写：含 context、不含 submit', () => {
    const coach = resolveSessionTools({ intent: 'FREE_COACH', userPrompt: '随便聊聊' });
    expect(coach.includes('vocabulary.learning.context')).toBe(true);
    expect(coach.includes('vocabulary.learning.submit')).toBe(false);
  });

  it('未知任务 id 回退到意图/提示词路径，不抛', () => {
    for (const task of ['no.such.task', 'constructor', '__proto__']) {
      expect(resolveSessionTools({ task, intent: 'GRADE', userPrompt: '随便聊聊' }))
        .toEqual([...BASE_TOOLS, 'mistakes.list']);
    }
  });

  it('resolveTaskTools：命中返回副本，未知/缺席返回 undefined', () => {
    expect(resolveTaskTools('vocabulary.explain')).toEqual([...VOCABULARY_EXPLAIN_TOOLS]);
    expect(resolveTaskTools('no.such.task')).toBeUndefined();
    expect(resolveTaskTools(undefined)).toBeUndefined();
    expect(resolveTaskTools('')).toBeUndefined();
  });
});
