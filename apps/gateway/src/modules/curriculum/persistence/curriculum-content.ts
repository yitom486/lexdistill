import { eq, and, asc, desc, inArray } from 'drizzle-orm';
import {
  ok,
  err,
  type Result,
  BusinessError,
  translateToBusinessError,
  nowIso, getTodayString,
} from '@lexdistill/shared';
import {
  selectAdaptiveKanaIds,
  type AdaptiveKanaQueueOptions,
} from '@lexdistill/learner-core';
import type { KanaItem, ReadingPassageSet, KanaLearningGuide } from '@lexdistill/protocol';
import { ReadingReviewSchema, ReadingReceiptSchema, KanaLearningGuideSchema, KanaTypeSchema, type KanaType } from '@lexdistill/protocol';
import type { HangulItem } from '@lexdistill/protocol';
import { HangulTypeSchema, type HangulType } from '@lexdistill/protocol';
import {
  curriculumKana,
  curriculumHangul,
  learningContentTemplates,
  documents,
  INITIAL_READING_SEEDS, readablePassages,
} from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { readKanaPracticeMemories } from '@lexdistill/storage-sqlite';
import { normalizeTrackLanguage } from '@lexdistill/shared';

/**
 * 课程域持久化：假名底座、内容模板、阅读篇目读写（G4：由 repository/domains/curriculum-reading.ts
 * 拆分而来；成绩回写类调用归 learning-progress，行为不变）。
 */
/**
 * 课程/阅读域（由 DrizzleLearnerRepository 搬迁而来，行为不变）。
 * 跨域调用一律走 `deps.repo`（接口方法）；同域互调直接调模块函数。
 */

/**
 * 获取五十音课程底座数据，支持按类型过滤
 */

/** DB TEXT 列 → KanaType；损坏值回退 SEION（读侧永不抛，种子/正常写入不受影响）。 */
function coerceKanaType(value: unknown): KanaType {
  const parsed = KanaTypeSchema.safeParse(value);
  return parsed.success ? parsed.data : 'SEION';
}

/**
 * DB JSON 列 → 结构化小讲义；课程资产损坏时只丢弃该字段，不影响假名表读取。
 */
function parseKanaLearningGuide(value: unknown): KanaLearningGuide | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  try {
    const parsed = KanaLearningGuideSchema.safeParse(JSON.parse(value) as unknown);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function mapKanaRow(row: typeof curriculumKana.$inferSelect): KanaItem {
  const learningGuide = parseKanaLearningGuide(row.learningGuideJson);
  return {
    id: row.id,
    type: coerceKanaType(row.type),
    hiragana: row.hiragana,
    katakana: row.katakana,
    romaji: row.romaji,
    row: row.row,
    col: row.col,
    ...(row.mnemonic ? { mnemonic: row.mnemonic } : {}),
    ...(learningGuide ? { learningGuide } : {}),
    audioText: row.audioText,
    sortOrder: row.sortOrder,
  };
}

export async function getCurriculumKana(
  deps: RepoDeps,
  type?: string
): Promise<Result<KanaItem[], BusinessError>> {
  try {
    let rows;
    if (type) {
      rows = await deps.db
        .select()
        .from(curriculumKana)
        .where(eq(curriculumKana.type, type))
        .orderBy(asc(curriculumKana.sortOrder));
    } else {
      rows = await deps.db
        .select()
        .from(curriculumKana)
        .orderBy(asc(curriculumKana.sortOrder));
    }

    const items: KanaItem[] = rows.map(mapKanaRow);

    return ok(items);
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'getCurriculumKana',
        entityId: type ?? 'ALL',
      })
    );
  }
}

/** 按用户逐项 FSRS 状态组建短题队列，课程内容本身仍是公共只读资产。 */
export async function getAdaptiveKanaQueue(
  deps: RepoDeps,
  userId: string,
  options?: AdaptiveKanaQueueOptions
): Promise<Result<KanaItem[], BusinessError>> {
  try {
    const types = options?.types;
    const rows =
      types && types.length > 0
        ? await deps.db
            .select()
            .from(curriculumKana)
            .where(inArray(curriculumKana.type, [...types]))
            .orderBy(asc(curriculumKana.sortOrder))
        : await deps.db.select().from(curriculumKana).orderBy(asc(curriculumKana.sortOrder));
    const scopedRows = options?.kanaIds ? rows.filter((row) => options.kanaIds!.includes(row.id)) : rows;
    const scriptType = options?.scriptType ?? 'HIRAGANA';
    const memories = await readKanaPracticeMemories(deps.db, userId, scriptType);
    const ids = selectAdaptiveKanaIds(
      scopedRows.map((row) => {
        const memory = memories.get(row.id);
        return {
          id: row.id,
          sortOrder: row.sortOrder,
          ...(memory ? { memory } : {}),
        };
      }),
      options?.limit
    );
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    return ok(
      ids.flatMap((id) => {
        const row = rowsById.get(id);
        return row ? [mapKanaRow(row)] : [];
      })
    );
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'getAdaptiveKanaQueue',
        entityId: userId,
      })
    );
  }
}

/** DB TEXT 列 → HangulType；损坏值回退 CONSONANT（读侧永不抛，种子/正常写入不受影响）。 */
function coerceHangulType(value: unknown): HangulType {
  const parsed = HangulTypeSchema.safeParse(value);
  return parsed.success ? parsed.data : 'CONSONANT';
}

/**
 * 获取谚文字母课程底座数据，支持按类型过滤
 */
export async function getCurriculumHangul(
  deps: RepoDeps,
  type?: string
): Promise<Result<HangulItem[], BusinessError>> {
  try {
    let rows;
    if (type) {
      rows = await deps.db
        .select()
        .from(curriculumHangul)
        .where(eq(curriculumHangul.type, type))
        .orderBy(asc(curriculumHangul.sortOrder));
    } else {
      rows = await deps.db
        .select()
        .from(curriculumHangul)
        .orderBy(asc(curriculumHangul.sortOrder));
    }

    const items: HangulItem[] = rows.map((r) => ({
      id: r.id,
      type: coerceHangulType(r.type),
      jamo: r.jamo,
      name: r.name,
      romanization: r.romanization,
      row: r.row,
      col: r.col,
      mnemonic: r.mnemonic ?? undefined,
      audioText: r.audioText,
      sortOrder: r.sortOrder,
    }));

    return ok(items);
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'getCurriculumHangul',
        entityId: type ?? 'ALL',
      })
    );
  }
}

/**
 * 读取 learning.content 内容模板（按 action / language / skill / format 过滤）
 */
export async function listContentTemplates(
  deps: RepoDeps,
  options: {
    action: string;
    language: string;
    skillId?: string | undefined;
    format?: string | undefined;
    genre?: string | undefined;
    limit?: number | undefined;
  }
): Promise<
  Result<
    Array<{
      id: string;
      language: string;
      action: string;
      format: string | null;
      skillId: string | null;
      difficulty: number;
      topic: string | null;
      genre: string | null;
      sortOrder: number;
      payload: Record<string, unknown>;
    }>,
    BusinessError
  >
> {
  try {
    const language = normalizeTrackLanguage(options.language);
    let rows = await deps.db
      .select()
      .from(learningContentTemplates)
      .where(
        and(
          eq(learningContentTemplates.action, options.action),
          eq(learningContentTemplates.language, language)
        )
      )
      .orderBy(asc(learningContentTemplates.sortOrder));

    if (options.format) {
      rows = rows.filter((r) => r.format === options.format);
    }
    if (options.genre) {
      const byGenre = rows.filter((r) => r.genre === options.genre);
      if (byGenre.length > 0) rows = byGenre;
    }
    if (options.skillId) {
      const bySkill = rows.filter((r) => r.skillId === options.skillId);
      if (bySkill.length > 0) {
        rows = bySkill;
      } else if (options.skillId.includes('particle')) {
        const particleRows = rows.filter((r) => r.skillId?.includes('particle'));
        if (particleRows.length > 0) rows = particleRows;
      }
    }

    const mapped = rows.map((r) => ({
      id: r.id,
      language: r.language,
      action: r.action,
      format: r.format,
      skillId: r.skillId,
      difficulty: r.difficulty,
      topic: r.topic,
      genre: r.genre,
      sortOrder: r.sortOrder,
      payload: JSON.parse(r.payload) as Record<string, unknown>,
    }));

    return ok(options.limit ? mapped.slice(0, options.limit) : mapped);
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'listContentTemplates',
        entityId: options.action,
      })
    );
  }
}
/**
 * 检索阅读理解篇目套题列表 (AI 分级篇目 / 真实新闻)
 */
const samples = new Map(INITIAL_READING_SEEDS.map(set => [set.id, set]));

export async function listReadingSets(
  deps: RepoDeps,
  userId: string,
  origin?: 'ai' | 'news' | 'user_import',
  language?: 'JA' | 'EN' | 'KO'
): Promise<Result<ReadingPassageSet[], BusinessError>> {
  try {
    const rows = await deps.db
      .select()
      .from(documents)
      .where(readablePassages(userId))
      .orderBy(desc(documents.createdAt));

    const receipts = deps.sqlite.query<{ set_id: string; receipt_json: string }, [string]>(
      `SELECT a.set_id, a.receipt_json FROM reading_attempts a JOIN (
        SELECT set_id, max(round) AS round FROM reading_attempts WHERE user_id = ?1 GROUP BY set_id
      ) last USING (set_id, round) WHERE a.user_id = ?1`
    ).all(userId);
    const latest = new Map(receipts.map(row => [row.set_id, ReadingReceiptSchema.parse(JSON.parse(row.receipt_json))]));
    const reviewRows = deps.sqlite.query<{ set_id: string; review_json: string }, [string]>(
      `SELECT a.set_id, a.review_json FROM reading_attempts a JOIN (
        SELECT set_id, max(round) AS round FROM reading_attempts
        WHERE user_id = ?1 AND review_json IS NOT NULL GROUP BY set_id
      ) last USING (set_id, round) WHERE a.user_id = ?1`
    ).all(userId);
    const reviews = new Map(reviewRows.map(row => {
      const review = ReadingReviewSchema.parse(JSON.parse(row.review_json));
      return [row.set_id, { ...review, due: !review.result && review.day < getTodayString() }];
    }));
    const sets: ReadingPassageSet[] = rows
      .map((row) => {
        let questions = [];
        if (row.astJson) {
          try {
            const parsed = JSON.parse(row.astJson);
            questions = parsed.questions || [];
          } catch {
            questions = [];
          }
        }
        const sample = row.userId === 'default_user' ? samples.get(row.id) : undefined;
        const local = !!sample || row.sourceKind === 'ai_generated';
        const summary = row.sourceKindDetail === 'full_text';
        const itemOrigin: ReadingPassageSet['origin'] =
          local ? 'ai' : row.sourceKind === 'news' ? 'news' : 'user_import';

        const upper = row.language.toUpperCase();
        const itemLang =
          upper === 'EN' ? ('EN' as const) : upper === 'KO' ? ('KO' as const) : ('JA' as const);

        return {
          id: row.id,
          origin: itemOrigin,
          lastAttempt: latest.get(row.id),
          review: reviews.get(row.id),
          title: row.title,
          topic: row.topic || '综合',
          difficulty: (row.difficulty ?? 2) as 1 | 2 | 3 | 4 | 5,
          language: itemLang,
          sourceLabel: sample?.sourceLabel ?? (local
            ? (row.sourceKindDetail === 'local_template' && row.sourcePublisher || '本地练习') :
            summary ? (row.newsPublisher ?? '新闻') + ' · RSS 摘要' : row.sourcePublisher || '来源未标注'),
          sourceUrl: sample ? undefined : row.sourceUrl ?? undefined,
          body: row.content,
          questions,
          createdAt: row.createdAt,
          // P3-B 回填结构化来源元数据
          sourceKind: local ? 'local_template' as const : summary ? 'rss_summary' as const :
            (row.sourceKindDetail as ReadingPassageSet['sourceKind']) ??
            (itemOrigin === 'ai' ? 'ai' : itemOrigin === 'user_import' ? 'user_import' : undefined),
          ...(row.fetchStatus
            ? { fetchStatus: row.fetchStatus as ReadingPassageSet['fetchStatus'] }
            : {}),
          ...(row.newsPublisher ? { publisher: row.newsPublisher } : {}),
        };
      })
      .filter((set) => {
        if (origin && set.origin !== origin) return false;
        if (language && set.language !== language) return false;
        return true;
      });

    return ok(sets);
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'listReadingSets',
        entityId: userId,
      })
    );
  }
}

/**
 * 新增阅读理解篇目套题
 */
export async function saveReadingSet(
  deps: RepoDeps,
  userId: string,
  set: ReadingPassageSet
): Promise<Result<ReadingPassageSet, BusinessError>> {
  try {
    const now = nowIso();
    const sourceKind =
      set.origin === 'news' ? 'news' : set.origin === 'ai' ? 'ai_generated' : 'user_import';

    // 已判分的题目和来源必须保持稳定。新篇目使用独立 ID。
    await deps.db.insert(documents).values({
      id: set.id,
      userId,
      title: set.title,
      sourceKind,
      language: set.language.toLowerCase(),
      content: set.body,
      astJson: JSON.stringify({ questions: set.questions }),
      topic: set.topic,
      difficulty: set.difficulty,
      sourceUrl: set.sourceUrl ?? null,
      sourcePublisher: set.sourceLabel,
      sourceKindDetail: set.sourceKind ?? null,
      fetchStatus: set.fetchStatus ?? null,
      newsPublisher: set.publisher ?? null,
      createdAt: set.createdAt || now,
      updatedAt: now,
    });

    return ok(set);
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'saveReadingSet',
        entityId: set.id,
      })
    );
  }
}
