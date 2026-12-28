import { z } from 'zod';
import type { AnkiCardFormat, CardSourceEntry } from '@lexdistill/flashcards/render';
import { invokeLocal } from './local-review.js';

const fields = z.record(z.string(), z.string());
const format = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/), name: z.string().trim().min(1),
  entryType: z.enum(['term', 'kanji', 'sentence']),
  deckName: z.string().optional(), modelName: z.string().optional(),
  fields, frontTemplate: z.string(), backTemplate: z.string(), css: z.string(),
  templateVersion: z.number().int().nonnegative().safe(), userModified: z.boolean(),
});
const stored = format.extend({ templateVersion: z.number().int().positive().safe() });

function matches(actual: AnkiCardFormat, draft: AnkiCardFormat) {
  return actual.id === draft.id && actual.name === draft.name.trim() &&
    actual.entryType === draft.entryType && actual.css === draft.css &&
    actual.frontTemplate === draft.frontTemplate && actual.backTemplate === draft.backTemplate &&
    (!draft.deckName || actual.deckName === draft.deckName) && (!draft.modelName || actual.modelName === draft.modelName) &&
    Object.keys(actual.fields).length === Object.keys(draft.fields).length &&
    Object.entries(draft.fields).every(([key, value]) => actual.fields[key] === value);
}

export async function localCardFormats() {
  const result = z.array(stored).safeParse(await invokeLocal('local_card_formats', {}));
  if (!result.success || !result.data.some(f => f.id === 'study-basic') ||
      new Set(result.data.map(f => f.id)).size !== result.data.length) {
    throw new Error('模板列表回执不完整，请重新读取。');
  }
  return { formats: result.data };
}

export async function localSaveCardFormat(draft: AnkiCardFormat) {
  const result = stored.safeParse(await invokeLocal('local_save_card_format', { format: draft }));
  if (!result.success || !result.data.userModified || !matches(result.data, draft) ||
      ![draft.templateVersion, draft.templateVersion + 1].includes(result.data.templateVersion)) {
    throw new Error('模板保存回执与当前草稿不符，请重新读取。');
  }
  return { format: result.data };
}

export async function localResetCardFormat(formatId: string, expectedVersion: number) {
  const result = stored.safeParse(await invokeLocal('local_reset_card_format', { formatId, expectedVersion }));
  if (!result.success || result.data.id !== formatId || result.data.userModified) {
    throw new Error('模板恢复回执与所选模板不符，请重新读取。');
  }
  return { format: result.data };
}

const preview = z.object({
  format, issues: z.array(z.string()),
  rendered: z.object({ fields, frontHtml: z.string(), backHtml: z.string() }),
});

export async function localPreviewCard(request: {
  formatId?: string;
  inlineFormat?: AnkiCardFormat;
  entry: CardSourceEntry;
}) {
  const result = preview.safeParse(await invokeLocal('local_preview_card', { request }));
  if (!result.success) throw new Error('模板预览回执不完整。');
  const { format: actual, rendered } = result.data;
  const draft = request.inlineFormat;
  const valid = draft
    ? actual.userModified && actual.templateVersion === 0 && matches(actual, draft)
    : actual.templateVersion > 0 && actual.id === (request.formatId ?? 'study-basic');
  if (!valid || Object.keys(actual.fields).length !== Object.keys(rendered.fields).length ||
      !Object.keys(actual.fields).every(key => Object.prototype.hasOwnProperty.call(rendered.fields, key))) {
    throw new Error('预览回执与当前模板不符。');
  }
  return result.data;
}
