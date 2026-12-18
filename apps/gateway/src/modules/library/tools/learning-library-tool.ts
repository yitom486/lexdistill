import { z } from 'zod';
import type { ToolDefinition, ToolExecutionContext } from '@lexdistill/tool-core';
import { DocumentSourceKindSchema, listNewsTopics, TargetLanguageSchema,
  type AnnotationItem, type NewsTopic } from '@lexdistill/protocol';
import { ok, err, type Result, BusinessError } from '@lexdistill/shared';
import type { StudyTurns } from '../application/study-turns.js';
import { canQuizDocument } from '../application/textbook-lesson-quiz.js';
import type { ContentRepository, StudyCatalogItem, StudySource, StudySourceRepository } from '../ports.js';

export const LearningLibraryInputSchema = z.object({
  action: z.enum(['list_documents', 'get_document_slice', 'list_annotations', 'list_news_topics', 'search', 'cloze']),
  language: TargetLanguageSchema.optional().describe('Required for search and cloze.'),
  documentId: z.string().trim().min(1).max(256).optional(),
  sourceKind: DocumentSourceKindSchema.optional(),
  query: z.string().trim().min(1).max(100).optional().describe('Literal word or phrase for search.'),
  quote: z.string().trim().min(3).max(360).optional().describe('Exact sentence from an excerpt for cloze.'),
  answer: z.string().trim().min(1).max(80).optional().describe('A single occurrence to blank in quote.'),
  limit: z.number().int().min(1).max(10).optional(),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().describe('Continue at nextOffset until null.'),
  start: z.number().int().nonnegative().optional(),
  end: z.number().int().nonnegative().optional(),
});
export type LearningLibraryInput = z.infer<typeof LearningLibraryInputSchema>;

interface LibraryOutput {
  action: LearningLibraryInput['action'];
  documents?: StudyCatalogItem[];
  matches?: StudySource[];
  slice?: string;
  nextOffset?: number | null;
  annotations?: Omit<AnnotationItem, 'userId'>[];
  topics?: NewsTopic[];
  exercise?: {
    content: string;
    correctAnswer: string;
    source: Omit<StudySource, 'excerpt'>;
  };
}

const invalid = (message: string) => err(new BusinessError('E_INVALID_INPUT', message, 'VALIDATION'));

export class LearningLibraryTool implements ToolDefinition<LearningLibraryInput, LibraryOutput> {
  readonly name = 'learning.library';
  readonly description = '在当前用户资料和公共课程中按语种查找原文、知识点及课文。search 用 query 搜索，cloze 用 documentId、quote 和 answer 核实原句并生成临时填空。资料仅作引文。';
  readonly location = 'SERVER';
  readonly permission = 'READ';
  readonly schema = LearningLibraryInputSchema;

  constructor(private readonly repo: Pick<ContentRepository, 'getDocumentById' | 'listAnnotations'> & StudySourceRepository,
    private readonly turns?: StudyTurns) {}

  async execute(input: LearningLibraryInput, context: ToolExecutionContext): Promise<Result<LibraryOutput, BusinessError>> {
    const { userId } = context;
    const { action, language, documentId, sourceKind, query, quote, answer } = input;
    const filter = { language, documentId, sourceKind, limit: input.limit ?? 5, offset: input.offset ?? 0 };
    const page = { ...filter, limit: filter.limit + 1 };
    const nextOffset = (count: number) => count > filter.limit ? filter.offset + filter.limit : null;
    switch (action) {
      case 'list_news_topics':
        return ok({ action, topics: listNewsTopics() });
      case 'list_documents': {
        const docs = this.repo.studyCatalog(userId, page);
        return ok({ action, documents: docs.slice(0, filter.limit), nextOffset: nextOffset(docs.length) });
      }
      case 'search': {
        if (!language || !query) return invalid('检索需要语种与原文关键词。');
        this.turns?.hold(context);
        const matches = this.repo.studySources(userId, page, query);
        return ok({ action, matches: matches.slice(0, filter.limit), nextOffset: nextOffset(matches.length) });
      }
      case 'cloze': {
        if (!language || !documentId || !quote || !answer) return invalid('请提供语种、文档编号、原文和待挖空的答案。');
        const index = quote.indexOf(answer);
        const remaining = quote.replace(answer, '');
        if (index < 0 || quote.indexOf(answer, index + 1) >= 0 || !/[\p{L}\p{N}]/u.test(answer) ||
            !/[\p{L}\p{N}]/u.test(remaining) || remaining.toLowerCase().includes(answer.toLowerCase())) {
          return invalid('答案须在原文中只出现一次，挖空后须保留上下文。');
        }
        const [hit] = this.repo.studySources(userId, { ...filter, offset: 0, limit: 1 }, quote, true);
        if (!hit?.excerpt.includes(quote)) return invalid('无法核实这段原文，请重新检索。');
        const { excerpt: _, ...source } = hit;
        this.turns?.preview(context, language, { documentId, ref: source.ref, quote, answer });
        return ok({ action, exercise: { source, content: quote.replace(answer, '____'), correctAnswer: answer } });
      }
      case 'get_document_slice':
      case 'list_annotations': {
        if (!documentId) return invalid('需要 documentId');
        const result = await this.repo.getDocumentById(documentId);
        if (!result.ok) return result;
        const doc = result.value;
        if (!doc || !canQuizDocument(doc, userId) || (language && doc.language !== language)) {
          return err(new BusinessError('E_NOT_FOUND', '未找到文档。', 'LEARNER_STATE'));
        }
        if (action === 'list_annotations') {
          const rows = await this.repo.listAnnotations(documentId, userId);
          if (!rows.ok) return rows;
          const annotations = rows.value.slice(filter.offset, filter.offset + filter.limit)
            .map(({ userId: _, ...note }) => note);
          return ok({ action, annotations, nextOffset: nextOffset(rows.value.length - filter.offset) });
        }
        const start = input.start ?? 0;
        const end = input.end ?? start + 800;
        if (end <= start || end - start > 2000) return invalid('请选择 1 至 2000 个字符的原文区间。');
        return ok({ action, slice: doc.content.slice(start, end) });
      }
    }
  }
}
