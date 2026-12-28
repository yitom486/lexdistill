import { z } from 'zod';
import {
  type ToolDefinition,
  type ToolExecutionContext,
  ToolPermissions,
  ToolLocations,
} from '@lexdistill/tool-core';
import { ok, err, type Result, BusinessError, isOk } from '@lexdistill/shared';
import type { LexiconRepository } from '../ports.js';
import type { LocalDictionaryEntry } from '../persistence/dictionary.js';
import { toolRequestId } from '../../../infrastructure/tool-request.js';
import { buildOjadSearchUrl } from '../application/dictionary-external-links.js';

export const DictionaryLookupInputSchema = z.object({
  language: z.enum(['ja', 'en', 'ko']),
  query: z.string().trim().min(1).max(64),
  /** P3-1 阅读上下文（可选）：阅读中查词透传文档与选区引用；缺省保持旧语义。 */
  documentId: z.string().trim().min(1).max(128).optional(),
  quote: z.string().trim().min(1).max(500).optional(),
});

export type DictionaryLookupInput = z.infer<typeof DictionaryLookupInputSchema>;

export interface DictionaryExternalLookup {
  provider: 'OJAD';
  url: string;
  opensExternally: true;
}

export interface DictionaryLookupOutput {
  entries: LocalDictionaryEntry[];
  externalLookup?: DictionaryExternalLookup | undefined;
}

/**
 * 本地可再分发词典的统一读取入口。
 *
 * OJAD 仅作为日语未命中时的用户主动外部检索深链：不请求、不爬取、不缓存其页面内容。
 */
export class DictionaryLookupTool
  implements ToolDefinition<DictionaryLookupInput, DictionaryLookupOutput>
{
  public readonly name = 'dictionary.lookup';
  public readonly description =
    '查询本地词典资产。日语未命中时仅返回可由用户主动打开的 OJAD 检索深链；绝不抓取 OJAD。';
  public readonly location = ToolLocations.SERVER;
  public readonly permission = ToolPermissions.READ;
  public readonly schema = DictionaryLookupInputSchema;

  constructor(private readonly learnerRepo: LexiconRepository) {}

  public async execute(
    input: DictionaryLookupInput,
    context: ToolExecutionContext
  ): Promise<Result<DictionaryLookupOutput, BusinessError>> {
    if (context.signal?.aborted) {
      return err(new BusinessError('E_TOOL_REVOKED', '当前学习回合已结束。', 'VALIDATION', false));
    }
    const record = !context.referenceOnly && context.userId && context.userId !== 'dictionary_http';
    const native = record ? this.learnerRepo.dictionaryBridge?.(context.userId) : undefined;
    const result = native
      ? await native.lookup(input, toolRequestId(context))
      : await this.learnerRepo.searchLocalDictionary(input.language, input.query);
    if (!isOk(result)) return result;

    // Standalone repositories keep their existing signals. The desktop commits both in lookup.
    if (record && !native) {
      const entries = result.value;
      void this.learnerRepo
        .recordDictionarySearch(
          context.userId,
          input.language,
          input.query,
          entries.length,
          entries[0]?.id
        )
        .catch(() => {});
      const top = entries[0];
      if (top) {
        void this.learnerRepo
          .recordTermExposure({
            userId: context.userId,
            language: input.language,
            headword: top.headword,
            ...(top.reading ? { reading: top.reading } : {}),
            source: 'lookup',
            // P3-1：阅读上下文直达 occurrence（可见性由 Repository 层校验）。
            ...(input.documentId ? { documentId: input.documentId } : {}),
            ...(input.quote ? { quote: input.quote } : {}),
          })
          .catch(() => {});
      }
    }

    const externalUrl =
      result.value.length === 0 && input.language === 'ja'
        ? buildOjadSearchUrl(input.query)
        : undefined;

    return ok({
      entries: result.value,
      ...(externalUrl
        ? {
            externalLookup: {
              provider: 'OJAD' as const,
              url: externalUrl,
              opensExternally: true as const,
            },
          }
        : {}),
    });
  }
}
