import { isOk, BusinessError } from '@lexdistill/shared';
import {
  fetchRssItemsWithFallback,
  resolveNewsFeedCandidates,
} from '../infrastructure/news-rss.js';
import { fetchNewsArticleFullText } from '../infrastructure/news-article-fetch.js';
import { buildReadingQuestionsFromNews, formatNewsBody } from './news-reading.js';
import {
  type StudyContentLanguage,
  normalizeContentLanguage,
} from './content-language-policy.js';

export interface GeneratedNewsPassage {
  title: string;
  body: string;
  sourceLabel: string;
  sourceUrl?: string | undefined;
  questions: Array<{
    id: string;
    prompt: string;
    options: Array<{ key: string; text: string }>;
    correctAnswer: string;
    explanation: string;
  }>;
  /** 是否成功用原文页正文替换了 RSS 摘要 */
  fromFullText: boolean;
  publisher: string;
  /**
   * 结构化来源类型，供 UI 与持久层判定展示与版权策略；
   * 取代过去对 sourceLabel 字符串的脆弱 includes 推断。
   */
  sourceKind: 'full_text' | 'rss_summary';
  fetchStatus: 'ok';
  /**
   * 可安全持久化到数据库的正文（P3-B 版权收口）。
   * - news + full_text: 仅 RSS 摘要（不长期存储无授权的第三方整篇正文）
   * - news + rss_summary: 与 body 一致
   * 路由据此写入 DB；当前会话仍可经 API 响应的 body 字段返回全文供即时阅读。
   */
  persistBody: string;
}

export async function generateNewsPassage(params: {
  setId: string;
  topic: string;
  language: StudyContentLanguage | string;
  /** @internal 确定性单测用；产品调用走全局 fetch */
  fetcher?: typeof fetch;
}): Promise<GeneratedNewsPassage> {
  const { setId, topic } = params;
  const language = normalizeContentLanguage(params.language);
  const candidates = resolveNewsFeedCandidates(topic, language);
  const rssRes = await fetchRssItemsWithFallback(candidates, {
    limit: 10,
    ...(params.fetcher ? { fetcher: params.fetcher } : {}),
  });

  if (!isOk(rssRes)) throw rssRes.error;
  const { items, feed } = rssRes.value;
  const article = items[Math.floor(Math.random() * items.length)];
  if (!article) throw new BusinessError('E_NEWS_RSS_EMPTY', '新闻源返回为空，请稍后再试或换栏目。', 'NETWORK', true);

  let fullText: string | undefined;
  if (article.link) {
    const fullRes = await fetchNewsArticleFullText(article.link, {
      ...(params.fetcher ? { fetcher: params.fetcher } : {}),
    });
    if (isOk(fullRes) && fullRes.value.fromFullText) {
      fullText = fullRes.value.text;
    }
  }

  const persistBody = formatNewsBody(article, language, {});
  const body = formatNewsBody(article, language, { fullText });
  const fromFullText = body !== persistBody;
  return {
    title: article.title,
    body,
    // 版权收口：DB 只存公开 RSS 摘要，不长期保存无授权的第三方整篇正文。
    persistBody,
    sourceLabel: fromFullText
      ? `${feed.publisher} · 原文摘录 · ${topic}`
      : `${feed.publisher} RSS · ${topic}`,
    ...(article.link ? { sourceUrl: article.link } : {}),
    questions: buildReadingQuestionsFromNews({
      setId,
      language,
      topic,
      article,
      publisher: feed.publisher,
    }),
    fromFullText,
    publisher: feed.publisher,
    sourceKind: fromFullText ? 'full_text' : 'rss_summary',
    fetchStatus: 'ok',
  };
}
