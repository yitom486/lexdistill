import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { BusinessError } from '@lexdistill/shared';
import { z } from 'zod';
import {
  AssessmentContentSchema, MaxQuestionRows, QuestionFileIdSchema, TargetLanguageSchema, type AssessmentContent, type QuestionFile,
} from '@lexdistill/protocol';
import { invalid, type Scope } from './item-versions.js';

const letters = [...'ABCDEFGH'];
const required = ['id', 'language', 'type', 'skillId', 'prompt', 'answer', 'explanation'];
const headers = new Set([...required, ...letters, 'passage', 'level']);
const rowSchema = z.object({ id: QuestionFileIdSchema, language: TargetLanguageSchema }).passthrough();

function csvRows(text: string): unknown[] {
  const rows: string[][] = parse(text, {
    bom: true, skip_empty_lines: true, trim: true, max_record_size: 20000,
    to: MaxQuestionRows + 2, relax_column_count: true,
  });
  const columns = rows.shift();
  if (!columns || required.some(key => !columns.includes(key)) || columns.some(key => !headers.has(key)) ||
      columns.length !== new Set(columns).size) invalid('CSV 表头缺失、重复或包含未知列。');
  return rows.map(cells => {
    if (cells.length !== columns.length) return null;
    const data = Object.fromEntries(columns.map((key, i) => [key, cells[i]!]));
    const { id, language, type, skillId, prompt, answer, explanation } = data;
    const common = { id, language, type, skillId, prompt, explanation, level: data['level'] || null, passage: data['passage'] || null };
    const choices = letters.map(key => data[key] ?? '');
    while (choices.at(-1) === '') choices.pop();
    if (type === 'fill' && choices.length === 0) return { ...common, answers: answer?.split('|') };
    return { ...common, options: choices, answer };
  });
}

export function readQuestionFile(file: QuestionFile) {
  let rows: unknown;
  try {
    rows = file.format === 'json' ? JSON.parse(file.text.replace(/^\uFEFF/, '')) : csvRows(file.text);
  } catch (e) {
    if (e instanceof BusinessError) throw e;
    invalid('题库格式无法解析，请检查 JSON 或 CSV 的引号和换行。');
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > MaxQuestionRows) invalid('每次需导入 1 至 500 条题目。');
  return { rows, digest: createHash('sha256').update(file.text, 'utf8').digest('hex') };
}

export function readFileItem(scope: Scope, raw: unknown): { externalId: string; content: AssessmentContent } | string {
  const row = rowSchema.safeParse(raw);
  if (!row.success) return '缺少有效的题目 ID、语种或 CSV 列数不正确';
  const { id, language, ...fields } = row.data;
  if (language !== scope.language) return '题目语种与当前学习语种不一致';
  const parsed = AssessmentContentSchema.safeParse({ passage: null, level: null, ...fields });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.code === 'custom') return issue.message;
    if (issue?.code === 'unrecognized_keys') return '包含不支持的题目字段';
    const field = issue?.path[0];
    if (field === 'answer' || field === 'answers') return '缺少正确答案或答案格式错误';
    if (field === 'options') return '选择题需提供 2 至 8 个连续且互不重复的选项';
    if (field === 'explanation') return '缺少有效解析';
    if (field === 'type') return '仅支持 choice 单选和 fill 填空';
    return '题目字段无效，请检查 ' + String(field ?? '格式');
  }
  if (!parsed.data.skillId.startsWith((language === 'ja' ? 'jp' : language) + '.')) return '考点与语种不符';
  return { externalId: id, content: parsed.data };
}
