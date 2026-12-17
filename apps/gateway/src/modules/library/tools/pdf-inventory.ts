import { z } from 'zod';
import { BusinessError } from '@lexdistill/shared';
import type { TextbookContentKind } from '@lexdistill/document-model';
import type { LessonContentBuffer } from './lesson-content-buffer.js';

export const inventorySchema = z.object({
  groups: z.array(z.object({
    page: z.number().int().positive().describe('原 PDF 物理页'),
    replaces: z.string().trim().min(1).max(120).optional().describe('只在修正单个漏匹配时填原片段。新片段须是同页唯一的原片段子串，且能匹配已暂存内容。'),
    kind: z.enum(['grammar', 'vocabulary', 'articles', 'sentences', 'exercises', 'material', 'options', 'continuation', 'blank', 'uncertain']),
    count: z.number().int().positive().max(500).describe('此组独立记录数，按题目数量计，选项、图例、答案不单独计题。'),
    anchors: z.array(z.string().trim().min(1).max(120)).min(1).max(500)
      .describe('一条原书记录一个原文短语。独立小题必须一题一个，禁止用栏目标题或共用指令代替。blank 或 uncertain 填理由。'),
  }).strict()).max(500).describe('首次清点全部页面，后续可追加遗漏项。空数组查询差额。'),
}).strict();

type Group = z.infer<typeof inventorySchema>['groups'][number];
type Unit = { page: number; kind: TextbookContentKind | 'options' | 'continuation'; anchor: string };
export interface PdfSource {
  pages: readonly number[];
  text: ReadonlyMap<number, string>;
}
const normalize = (value: string) => value.normalize('NFKC').replace(/[\s\p{P}]/gu, '').toLowerCase();
// Suggest a literal source line for re-reading. Never accept an approximate match as evidence.
function nearbyLine(raw: string, key: string) {
  const parts = Array.from(key);
  const fragments = new Set(parts.slice(1).map((c, i) => parts[i]! + c));
  let best = 0, hint = '';
  for (const line of raw.split('\n')) {
    const chars = Array.from(normalize(line));
    const score = chars.slice(1).filter((c, i) => fragments.has(chars[i]! + c)).length;
    if (score > best) { best = score; hint = line.trim().slice(0, 150); }
  }
  return hint ? '可复查原文行 ' + JSON.stringify(hint) : '';
}

function invalid(message: string): never {
  throw new BusinessError('E_PDF_INVENTORY', message, 'VALIDATION', true);
}

// Only one original row can satisfy each unit. A long and a short excerpt may overlap.
// Find an augmenting path instead of letting an early, ambiguous match consume the only candidate.
function unmatched(units: Unit[], rows: string[][]) {
  const edges = units.map(unit => {
    const key = normalize(unit.anchor);
    return rows.flatMap((texts, i) => texts.some(text => text.includes(key)) ? [i] : []);
  });
  const taken = new Map<number, number>();
  // Try unused rows first. Dense overlapping labels otherwise cause repeated recursive rematches.
  function match(i: number, seen: Set<number>): boolean {
    const free = edges[i]!.find(row => !taken.has(row));
    if (free !== undefined) {
      taken.set(free, i);
      return true;
    }
    for (const row of edges[i]!) {
      if (seen.has(row)) continue;
      seen.add(row);
      const owner = taken.get(row);
      if (owner === undefined || match(owner, seen)) {
        taken.set(row, i);
        return true;
      }
    }
    return false;
  }
  const gaps = units.filter((_, i) => !match(i, new Set()));
  return { gaps, taken };
}

// A saved dialogue may contain several complete sentences. Accept an extra anchor only
// on its own line in a uniquely identified same-page group. A substring is insufficient.
function matchDialogueLines(gaps: Unit[], rows: Array<{ ref: string; lines: string[] }>,
  matches: Array<Unit & { ref: string }>) {
  const candidates = new Map<string, string[]>();
  for (const row of rows) {
    if (row.lines.length < 2) continue;
    const owner = matches.find(m => m.kind === 'sentences' && m.ref === row.ref);
    if (!owner) continue;
    const first = normalize(owner.anchor);
    if (!row.lines.some(line => line.includes(first))) continue;
    for (const line of row.lines) {
      if (!line || line.includes(first)) continue;
      const key = JSON.stringify([owner.page, line]);
      const refs = candidates.get(key) ?? [];
      refs.push(row.ref);
      candidates.set(key, refs);
    }
  }
  return gaps.filter(unit => {
    const refs = candidates.get(JSON.stringify([unit.page, normalize(unit.anchor)]));
    if (refs?.length !== 1) return true;
    matches.push({ ...unit, ref: refs[0]! });
    return false;
  });
}

function reviewChoices(rows: ReturnType<LessonContentBuffer['sourceRows']>) {
  const issues: string[] = [];
  const choices = rows.flatMap(row => row.choice ? [row.choice] : []);
  const seen = new Set<string>();
  for (const { explanation, answer, options } of choices) {
    const reason = normalize(explanation);
    if (!reason || answer.some(value => normalize(value) === reason) || seen.has(reason)) {
      issues.push('选择题请逐题在 explanation 中给出原书答案依据或独立解题理由，不能用选项本身或重复套话代替。');
      break;
    }
    seen.add(reason);
  }
  // A uniform answer position is a review signal, never a reason to silently change an answer.
  const single = choices.filter(item => item.answer.length === 1);
  const positions = new Set(single.map(item => item.options.indexOf(item.answer[0]!)));
  const uniformProbability = single.slice(1).reduce((p, item) => p / item.options.length, 1);
  if (positions.size === 1 && uniformProbability < 0.01) {
    issues.push('整组单选题答案位置完全相同，请根据原题或答案页逐题复核，不能为了通过检查而调换选项。');
  }
  return issues;
}

const labels = {
  exercises: '练习', grammar: '知识点', vocabulary: '词汇', sentences: '例句',
  articles: '文章或会话', material: '整理材料', options: '配套选项', continuation: '续页',
};

export class PdfInventory {
  private units: Unit[] = [];
  private blanks = new Set<number>();
  private readonly text: Map<number, string>;
  constructor(private readonly source: PdfSource) {
    this.text = new Map([...source.text].map(([page, text]) => [page, normalize(text)]));
  }

  requirePlan() {
    if (!this.units.length) invalid('请先用 inventory_pages 提交本章逐页原文清单。');
  }

  private expand(group: Group, blanks: Set<number>): Unit[] {
    const { page, anchors, kind } = group;
    if (!this.source.pages.includes(page)) invalid('清单页码超出本章，请使用本轮提供的原 PDF 物理页。');
    if (group.count !== anchors.length) invalid(`第 ${page} 页${kind in labels ? labels[kind as Unit['kind']] : '备注'} 预计 ${group.count} 项，提供了 ${anchors.length} 个片段。每个独立记录只取一段，不能按选项拆分。`);
    if (kind === 'uncertain') invalid(`第 ${page} 页存在未确认内容，请复核原页。原因为 ${anchors[0]}`);
    const text = this.text.get(page);
    if (kind === 'blank') {
      if (text) invalid(`第 ${page} 页含有文字，不能标记为空白页。`);
      blanks.add(page);
      return [];
    }
    return anchors.map(anchor => {
      const key = normalize(anchor);
      if (!key || (text !== undefined && !text.includes(key))) {
        invalid(`第 ${page} 页找不到「${anchor}」。请保留原文拼写，改取另一个准确短语。${nearbyLine(this.source.text.get(page) ?? '', key)}`);
      }
      return { page, kind, anchor };
    });
  }

  // Only shorten a missing excerpt when its location and the corresponding staged row are unambiguous.
  private revise(group: Group, buffer: LessonContentBuffer) {
    const [unit] = this.expand(group, new Set());
    if (!unit || group.count !== 1) invalid('每次只修正一项。');
    const previous = this.report(buffer);
    const old = previous.missing.find(u => u.page === unit.page && u.kind === unit.kind && u.anchor === group.replaces);
    const text = this.text.get(unit.page);
    const key = normalize(unit.anchor);
    if (!old || !text || !normalize(old.anchor).includes(key) || text.indexOf(key) !== text.lastIndexOf(key) ||
      this.units.some(u => u.page === unit.page && u.kind === unit.kind && normalize(u.anchor) === key)) {
      invalid('无法唯一定位同一原文。保留原清单，请复查并修正暂存记录。');
    }
    const revised = this.units.map(u => u === old ? unit : u);
    const after = this.report(buffer, revised);
    if (after.missing.length !== previous.missing.length - 1 ||
      after.missing.some(u => !previous.missing.includes(u))) invalid('新片段没有补上原缺口，请先核查暂存内容。');
    this.units = revised;
  }

  record(raw: unknown, buffer: LessonContentBuffer) {
    const parsed = inventorySchema.safeParse(raw);
    if (!parsed.success) invalid('清单格式有误，请按 page、kind、count、anchors 分组提交。');
    const revision = parsed.data.groups.find(g => g.replaces !== undefined);
    if (revision) {
      if (parsed.data.groups.length !== 1) invalid('修正不能与追加混用。');
      return this.revise(revision, buffer);
    }
    const blanks = new Set(this.blanks);
    const units = [...this.units];
    const supplied = new Set<string>();
    const keys = new Set(units.map(u => JSON.stringify([u.page, u.kind, normalize(u.anchor)])));
    for (const group of parsed.data.groups) {
      const expanded = this.expand(group, blanks);
      const known = expanded.filter(u => keys.has(JSON.stringify([u.page, u.kind, normalize(u.anchor)])));
      if (known.length && known.length < expanded.length)
        invalid('清单已接收。请用 groups 空数组查看原清单，不要重新清点。确有遗漏时只提交新增项。');
      for (const unit of expanded) {
        const key = JSON.stringify([unit.page, unit.kind, normalize(unit.anchor)]);
        if (supplied.has(key)) invalid('同页同类条目需要不同原文片段，遇到重复请扩展上下文。');
        supplied.add(key);
        if (keys.has(key)) continue;
        keys.add(key);
        units.push(unit);
        if (units.length > 2000) invalid('本章清单过大，请拆分章节。');
      }
    }
    const seen = new Set(units.map(u => u.page));
    if (units.some(u => blanks.has(u.page))) invalid('同一页不能同时为空白页和内容页。');
    const absent = this.source.pages.filter(page => !seen.has(page) && !blanks.has(page));
    if (absent.length) invalid('清单还缺少原 PDF 页 ' + absent.join('、') + '，请重新提交完整清单。');
    if (units.some(u => u.kind === 'options') && !units.some(u => u.kind === 'exercises')) {
      invalid('单独的选项需要对应题干，请同时清点题干所在页。');
    }
    if (!units.some(u => u.kind !== 'continuation')) invalid('本章缺少可核对的原文清单。');
    this.units = units;
    this.blanks = blanks;
  }

  report(buffer: LessonContentBuffer, units = this.units) {
    this.requirePlan();
    const missing: Unit[] = [];
    const extra: string[] = [];
    const matches: Array<Unit & { ref: string }> = [];
    const rows = buffer.sourceRows().map(row => ({ ...row, texts: row.texts.map(normalize),
      lines: row.kind === 'sentences' ? row.texts.flatMap(text => text.split(/\r?\n/).map(normalize)) : [] }));
    for (const kind of Object.keys(labels) as Unit['kind'][]) {
      const planned = units.filter(unit => unit.kind === kind);
      if (kind === 'options') {
        // Side-by-side or cross-page choices are evidence for an exercise, not extra questions.
        const choices = rows.filter(row => row.choice);
        const { gaps, taken } = unmatched(planned, choices.map(row => row.choice!.options.map(normalize)));
        missing.push(...gaps);
        for (const [row, unit] of taken) matches.push({ ...planned[unit]!, ref: choices[row]!.ref });
        continue;
      }
      if (kind === 'continuation') {
        for (const unit of planned) {
          const row = rows.find(row => row.texts.some(t => t.includes(normalize(unit.anchor))));
          if (!row) missing.push(unit);
          else matches.push({ ...unit, ref: row.ref });
        }
        continue;
      }
      const actual = rows.filter(row => row.kind === kind);
      // A passage or a material sheet can span many paragraphs. Never count a shared row as two questions.
      if (kind === 'articles' || kind === 'material' || kind === 'grammar') {
        const seen = new Set<string>();
        for (const unit of planned) {
          const key = normalize(unit.anchor);
          const row = actual.find(row => !seen.has(row.ref) && row.texts.some(t => t.includes(key)))
            ?? actual.find(row => row.texts.some(t => t.includes(key)));
          if (row) { seen.add(row.ref); matches.push({ ...unit, ref: row.ref }); }
          else missing.push(unit);
        }
        if (seen.size < actual.length) extra.push(`${labels[kind]} ${actual.length - seen.size} 条`);
        continue;
      }
      const { gaps, taken } = unmatched(planned, actual.map(row => row.texts));
      for (const [row, unit] of taken) {
        matches.push({ ...planned[unit]!, ref: actual[row]!.ref });
      }
      missing.push(...(kind === 'sentences' ? matchDialogueLines(gaps, actual, matches) : gaps));
      const excess = actual.length - taken.size;
      if (excess) extra.push(`${labels[kind]} ${excess} 条`);
    }
    return { expected: units.length, missing, extra, matches, issues: reviewChoices(rows) };
  }

  progress(buffer: LessonContentBuffer) {
    const { missing, extra, issues } = this.report(buffer);
    return { remaining: missing.length, next: missing.slice(0, 3), extra, issues };
  }

  verify(buffer: LessonContentBuffer) {
    const report = this.report(buffer);
    if (!report.missing.length && !report.extra.length && !report.issues.length) return report;
    const details = report.missing.slice(0, 5).map(u => `第 ${u.page} 页${labels[u.kind]}「${u.anchor}」`);
    if (report.extra.length) details.push('未匹配清单的记录 ' + report.extra.join('、'));
    details.push(...report.issues);
    throw new BusinessError('E_PDF_INCOMPLETE',
      `本章需复核，清单共 ${report.expected} 项，缺 ${report.missing.length} 项。暂未保存。\n${details.join('、')}`,
      'VALIDATION', true, { missing: report.missing, extra: report.extra, issues: report.issues });
  }
}
