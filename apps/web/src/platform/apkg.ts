import { z } from 'zod';
import { FIELD_MARKERS } from '@lexdistill/flashcards/render';
import { DEFAULT_USER_ID } from '../queries/query-keys.js';
import { invokeLocal } from './local-review.js';

const count = z.number().int().nonnegative().safe();
const name = z.string().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const language = z.enum(['en', 'ja', 'ko']);
const model = z.object({
  modelName: name, ankiFields: z.array(name), front: z.string(), back: z.string(), css: z.string(),
  fieldMapping: z.record(name, z.enum(FIELD_MARKERS).nullable()), compatIssues: z.array(z.string()), exampleNoteCount: count,
}).refine(m => Object.keys(m.fieldMapping).length === m.ankiFields.length &&
  m.ankiFields.every(field => Object.prototype.hasOwnProperty.call(m.fieldMapping, field)));
const analysis = z.object({
  digest, fileLabel: name, noteCount: count, cardCount: count,
  decks: z.array(z.object({ name, noteCount: count })), models: z.array(model),
  mediaFileCount: count, mediaRefCount: count, truncated: z.literal(false),
});
const imported = z.object({
  digest, language, userId: z.literal(DEFAULT_USER_ID), created: count, skippedDuplicate: count,
  skippedEmpty: count, mediaSkipped: count, mediaStored: count, decks: z.array(name), truncated: z.boolean(),
});
const exported = z.object({
  filename: name.regex(/\.apkg$/i), noteCount: count, language: language.nullable(), userId: z.literal(DEFAULT_USER_ID),
  formatId: name, truncated: z.boolean(),
});

export async function localAnalyzeApkg(filePath: string) {
  const parsed = analysis.safeParse(await invokeLocal('local_analyze_apkg', { filePath }));
  if (!parsed.success || parsed.data.fileLabel !== filePath.split(/[\\/]/).pop() ||
      new Set(parsed.data.decks.map(d => d.name)).size !== parsed.data.decks.length ||
      parsed.data.decks.reduce((n, d) => n + d.noteCount, 0) !== parsed.data.noteCount) {
    throw new Error('APKG 分析回执与文件不符，请重新选择。');
  }
  return parsed.data;
}

export async function localCancelApkgImport(requestId: string) {
  const accepted = await invokeLocal('local_cancel_apkg_import', { requestId });
  if (accepted !== true) throw new Error('导入已结束或正在提交，请等待结果。');
}

export async function localImportApkg(request: {
  filePath: string; digest?: string; language: z.infer<typeof language>; deckNames?: string[]; maxNotes?: number;
}, requestId: string) {
  const selected = request.deckNames;
  if (!selected?.length || !request.digest) throw new Error('请先分析文件并选择要导入的牌组。');
  const parsed = imported.safeParse(await invokeLocal('local_import_apkg', { request, requestId }));
  if (!parsed.success || parsed.data.digest !== request.digest || parsed.data.language !== request.language ||
      !parsed.data.decks.every(d => selected.includes(d)) || parsed.data.decks.length > parsed.data.created ||
      parsed.data.created + parsed.data.skippedEmpty + parsed.data.skippedDuplicate > (request.maxNotes ?? 5000)) {
    throw new Error('APKG 导入回执与所选内容不符，请先核对生词本。');
  }
  return parsed.data;
}

export async function localExportApkg(request: {
  language?: z.infer<typeof language>; deckName?: string; formatId?: string; maxCards?: number;
}) {
  const raw = await invokeLocal('local_export_apkg', { request });
  if (raw === null) return null;
  const parsed = exported.safeParse(raw);
  if (!parsed.success || parsed.data.language !== (request.language ?? null) ||
      parsed.data.formatId !== (request.formatId ?? 'study-basic') || parsed.data.noteCount > (request.maxCards ?? 10000)) {
    throw new Error('APKG 导出回执不完整，请检查保存位置。');
  }
  return parsed.data;
}
