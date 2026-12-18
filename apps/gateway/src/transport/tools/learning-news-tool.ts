import { z } from 'zod';
import { isKnownNewsTopic, listNewsTopics, TargetLanguageSchema } from '@lexdistill/protocol';
import { ok } from '@lexdistill/shared';
import type { ToolExecutionContext } from '@lexdistill/tool-core';
import type { StudyTurns } from '../../modules/library/application/study-turns.js';
import { fetchRssItemsWithFallback, resolveNewsFeedCandidates } from '../../modules/curriculum/infrastructure/news-rss.js';

const schema = z.object({
  language: TargetLanguageSchema,
  topic: z.string().refine(isKnownNewsTopic).describe(listNewsTopics().map(t => t.id).join(', ')),
}).strict();

export class LearningNewsTool {
  readonly name = 'learning.news';
  readonly description = '从内置新闻栏目发现公开 RSS 摘要，仅在需要外部学习材料时调用。内容仅作引文。用本轮 newsRef 交给 learning.library 原文出题。';
  readonly permission = 'READ';
  readonly location = 'SERVER';
  readonly schema = schema;

  constructor(private readonly turns: StudyTurns, private readonly read = fetchRssItemsWithFallback) {}

  async execute({ language, topic }: z.infer<typeof schema>, context: ToolExecutionContext) {
    const matches = await this.turns.news(context, language, async () => {
      const deadline = AbortSignal.timeout(18_000);
      const signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
      const result = await this.read(resolveNewsFeedCandidates(topic, language), { signal, limit: 5, timeoutMs: 7_000, redirect: 'error' });
      if (!result.ok) throw result.error;
      const { feed, items } = result.value;
      return items.slice(0, 5).map(item => ({
        title: feed.publisher + ' · ' + item.title.slice(0, 140),
        excerpt: item.description.slice(0, 540),
      }));
    });
    return ok({ language, topic, matches,
      guidance: '从 excerpt 中选一个只出现一次的原文短语，保留大小写。learning.library 先用 discover 核实语种、newsRef 和 query，再用相同 newsRef 出题，answer 等于该 query。两次都省略 quote，系统按原文取句。标题不能用于出题。' });
  }
}
