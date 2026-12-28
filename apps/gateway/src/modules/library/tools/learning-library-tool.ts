import { canBlank, distractorsSchema, makeChoices, newsSentence, questionText } from '../study-exercise.js';
import { z } from 'zod';
import type { ToolDefinition, ToolExecutionContext } from '@lexdistill/tool-core';
import { DocumentSourceKindSchema, listNewsTopics, TargetLanguageSchema,
  type AnnotationItem, type NewsTopic } from '@lexdistill/protocol';
import { ok, err, type Result, BusinessError } from '@lexdistill/shared';
import type { StudyTurns } from '../application/study-turns.js';
import type { StudyCatalogItem, StudyPoint, StudySource, StudySourceRepository } from '../ports.js';

export const LearningLibraryInputSchema = z.object({
  action: z.enum(['list_documents', 'get_document_slice', 'list_annotations', 'list_news_topics', 'search', 'discover', 'cloze', 'choice']),
  language: TargetLanguageSchema.optional().describe('Required for search, discover, cloze and choice.'),
  distractors: distractorsSchema.optional().describe('For choice only: two or three plausible alternatives, excluding answer.'),
  newsRef: z.string().uuid().optional().describe('Instead of documentId, use the current learning.news receipt.'),
  documentId: z.string().trim().min(1).max(256).optional(),
  sourceKind: DocumentSourceKindSchema.optional(),
  query: z.string().trim().min(1).max(100).optional().describe('Literal word or phrase for search.'),
  quote: z.string().trim().min(3).max(360).optional().describe('Exact source sentence for local documents. Omit for newsRef when the phrase identifies one sentence.'),
  answer: z.string().trim().min(1).max(80).optional().describe('A single occurrence to blank in quote.'),
  limit: z.number().int().min(1).max(10).optional(),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().describe('Continue at nextOffset until null.'),
  start: z.number().int().nonnegative().optional(),
  end: z.number().int().nonnegative().optional(),
});
export type LearningLibraryInput = z.infer<typeof LearningLibraryInputSchema>;

type Citation = Omit<StudySource, 'excerpt'> | { kind: 'news'; ref: string; title: string };

interface LibraryOutput {
  evidence?: { focus: string; quote: string; source: Citation };
  action: LearningLibraryInput['action'];
  documents?: StudyCatalogItem[];
  matches?: StudySource[];
  points?: StudyPoint[];
  slice?: string;
  nextOffset?: number | null;
  annotations?: Omit<AnnotationItem, 'userId'>[];
  topics?: NewsTopic[];
  exercise?: {
    content: string;
    correctAnswer: string;
    source: Citation;
  };
}

const invalid = (message: string) => err(new BusinessError('E_INVALID_INPUT', message, 'VALIDATION'));

export class LearningLibraryTool implements ToolDefinition<LearningLibraryInput, LibraryOutput> {
  readonly name = 'learning.library';
  readonly description = '在当前用户资料和公共课程中按语种查找原文、知识点及课文。discover 用可选 query 查知识点和同课例句，可附 quote 与来源核实提炼的短语。search 查原文。cloze 填空或 choice 选择题用 documentId、quote 和 answer。新闻只需 newsRef 和 answer，choice 另传 distractors。资料仅作引文。';
  readonly location = 'SERVER';
  readonly permission = 'READ';
  readonly schema = LearningLibraryInputSchema;

  constructor(private readonly repo: StudySourceRepository,
    private readonly turns?: StudyTurns) {}

  async execute(input: LearningLibraryInput, context: ToolExecutionContext): Promise<Result<LibraryOutput, BusinessError>> {
    const { userId } = context;
    const current = this.turns?.capture(context) ?? (() => !context.signal?.aborted);
    const expired = () => err(new BusinessError('E_CLOZE_SCOPE', '本轮学习资料查询已结束。', 'LEARNER_STATE'));
    if (!current()) return expired();
    const { action, language, documentId, sourceKind, query, answer } = input;
    const news = input.newsRef && language ? this.turns?.excerpt(context, language, input.newsRef) : undefined;
    const focus = action === 'discover' ? query : answer;
    const quote = input.quote ?? (news && language && focus ? newsSentence(language, news.excerpt, focus) : undefined);
    const filter = { language, documentId, sourceKind, limit: input.limit ?? 5, offset: input.offset ?? 0 };
    const page = { ...filter, limit: filter.limit + 1 };
    const nextOffset = (count: number) => count > filter.limit ? filter.offset + filter.limit : null;
    const cite = async (sentence: string): Promise<Result<Citation | undefined, BusinessError>> => {
      if (input.newsRef) {
        if (documentId || !language || !news?.excerpt.includes(sentence)) return ok(undefined);
        return ok({ kind: 'news', ref: input.newsRef, title: news.title });
      }
      if (!documentId) return ok(undefined);
      const result = await this.repo.studySources(userId, { ...filter, offset: 0, limit: 1 }, sentence, true);
      if (!result.ok) return result;
      const [hit] = result.value;
      if (!hit?.excerpt.includes(sentence)) return ok(undefined);
      const { excerpt: _, ...source } = hit;
      return ok(source);
    };
    switch (action) {
      case 'list_news_topics':
        return ok({ action, topics: listNewsTopics() });
      case 'list_documents': {
        const result = await this.repo.studyCatalog(userId, page);
        if (!current()) return expired();
        if (!result.ok) return result;
        const docs = result.value;
        return ok({ action, documents: docs.slice(0, filter.limit), nextOffset: nextOffset(docs.length) });
      }
      case 'discover': {
        if (!language) return invalid('发现知识点需要指定语种。');
        this.turns?.hold(context);
        if (input.newsRef && !quote) return invalid('无法唯一确定摘要中的原句，请核对短语或提供确切的 quote。');
        let evidence: LibraryOutput['evidence'];
        if (quote) {
          const citation = await cite(quote);
          if (!current()) return expired();
          if (!citation.ok) return citation;
          const source = citation.value;
          if (!source) return invalid('未找到逐字相同的原句。核对本轮 newsRef 与 excerpt 或文档原文，不可使用标题代替摘要。');
          if (!query || !quote.includes(query) || !/[\p{L}\p{N}]/u.test(query)) {
            return invalid('请提供能在原句中逐字核实的短语及其出处。');
          }
          evidence = { focus: query, quote, source };
        }
        const result = await this.repo.studyPoints(userId, page, query);
        if (!current()) return expired();
        if (!result.ok) return result;
        const points = result.value;
        return ok({ action, ...(evidence ? { evidence } : {}), points: points.slice(0, filter.limit),
          nextOffset: nextOffset(points.length) });
      }
      case 'search': {
        if (!language || !query) return invalid('检索需要语种与原文关键词。');
        this.turns?.hold(context);
        const result = await this.repo.studySources(userId, page, query);
        if (!current()) return expired();
        if (!result.ok) return result;
        const matches = result.value;
        return ok({ action, matches: matches.slice(0, filter.limit), nextOffset: nextOffset(matches.length) });
      }
      case 'choice':
      case 'cloze': {
        if (action === 'cloze' && input.distractors) return invalid('带选项的练习请使用 choice。');
        if (!language || !quote || !answer || (!!documentId === !!input.newsRef)) {
          return invalid('请提供语种、原句、答案，以及 documentId 或本轮 newsRef 其中之一。');
        }
        if (!canBlank(quote, answer)) {
          return invalid('答案须在原文中只出现一次，挖空后须保留上下文。');
        }
        this.turns?.hold(context);
        const citation = await cite(quote);
        if (!current()) return expired();
        if (!citation.ok) return citation;
        const source = citation.value;
        if (!source) return invalid('无法核实这段原文，请重新检索。');
        const item = { quote, answer, choices: action === 'choice' ? makeChoices(answer, input.distractors) : null };
        const origin = source.kind === 'news'
          ? { documentId: null, newsTitle: source.title }
          : { documentId: source.documentId, newsTitle: null };
        const preview = await this.turns?.preview(context, language, { ...origin, ref: source.ref, ...item });
        if (!current()) return expired();
        return ok({ action, exercise: { source, content: questionText(preview ?? item), correctAnswer: answer } });
      }
      case 'get_document_slice':
      case 'list_annotations': {
        if (!documentId) return invalid('需要 documentId');
        if (action === 'list_annotations') {
          const rows = await this.repo.studyAnnotations(userId, {
            documentId, language, offset: page.offset, limit: page.limit,
          });
          if (!current()) return expired();
          if (!rows.ok) return rows;
          const annotations = rows.value.slice(0, filter.limit)
            .map(({ userId: _, ...note }) => note);
          return ok({ action, annotations, nextOffset: nextOffset(rows.value.length) });
        }
        const start = input.start ?? 0;
        const end = input.end ?? start + 800;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end - start > 2000) {
          return invalid('请选择 1 至 2000 个字符的原文区间。');
        }
        const result = await this.repo.studySlice(userId, { documentId, language, start, end });
        if (!current()) return expired();
        return result.ok ? ok({ action, slice: result.value }) : result;
      }
    }
  }
}
