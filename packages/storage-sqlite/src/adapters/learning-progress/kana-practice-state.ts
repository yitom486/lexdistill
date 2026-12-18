import { FlashcardSchema } from '@lexdistill/protocol';
import { and, eq } from 'drizzle-orm';
import type {
  KanaPracticeMemory,
  KanaPracticeScriptType,
} from '@lexdistill/learner-core';
import { kanaPracticeStates } from '../../schema.js';
import type { DrizzleDb } from '../../connection.js';

/**
 * D3 起家在 storage-sqlite（前身 gateway infrastructure/persistence/kana-practice-state.ts，
 * 逻辑不变）。签名已是 `DrizzleDb` 显式参数，零改动；learner-core 仅 type-only
 * 引用（commander 特批计入类型边，见包 README）。
 */

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}


/** DB TEXT → FSRS：损坏状态只视为未练习，读侧不把坏数据传入调度器。 */
export function parseKanaPracticeMemory(
  fsrsJson: string | null | undefined,
  consecutiveErrors: unknown
): KanaPracticeMemory | undefined {
  if (typeof fsrsJson !== 'string' || fsrsJson.trim() === '') return undefined;

  try {
    const result = FlashcardSchema.shape.fsrs.safeParse(JSON.parse(fsrsJson));
    if (!result.success) return undefined;
    return { fsrs: result.data, consecutiveErrors: isNonNegativeInteger(consecutiveErrors) ? consecutiveErrors : 0 };
  } catch {
    return undefined;
  }
}

export async function readKanaPracticeMemories(
  db: DrizzleDb,
  userId: string,
  scriptType: KanaPracticeScriptType
): Promise<Map<string, KanaPracticeMemory>> {
  const rows = await db
    .select()
    .from(kanaPracticeStates)
    .where(
      and(
        eq(kanaPracticeStates.userId, userId),
        eq(kanaPracticeStates.scriptType, scriptType)
      )
    );

  const memories = new Map<string, KanaPracticeMemory>();
  for (const row of rows) {
    const memory = parseKanaPracticeMemory(row.fsrsJson, row.consecutiveErrors);
    if (memory) memories.set(row.kanaId, memory);
  }
  return memories;
}

export async function saveKanaPracticeMemory(
  db: DrizzleDb,
  userId: string,
  kanaId: string,
  scriptType: KanaPracticeScriptType,
  memory: KanaPracticeMemory,
  updatedAt: string
): Promise<void> {
  const existing = await db
    .select({ kanaId: kanaPracticeStates.kanaId })
    .from(kanaPracticeStates)
    .where(
      and(
        eq(kanaPracticeStates.userId, userId),
        eq(kanaPracticeStates.kanaId, kanaId),
        eq(kanaPracticeStates.scriptType, scriptType)
      )
    )
    .limit(1);

  const values = {
    userId,
    kanaId,
    scriptType,
    fsrsJson: JSON.stringify(memory.fsrs),
    consecutiveErrors: memory.consecutiveErrors,
    updatedAt,
  };

  if (existing.length > 0) {
    await db
      .update(kanaPracticeStates)
      .set({
        fsrsJson: values.fsrsJson,
        consecutiveErrors: values.consecutiveErrors,
        updatedAt: values.updatedAt,
      })
      .where(
        and(
          eq(kanaPracticeStates.userId, userId),
          eq(kanaPracticeStates.kanaId, kanaId),
          eq(kanaPracticeStates.scriptType, scriptType)
        )
      );
    return;
  }

  await db.insert(kanaPracticeStates).values(values);
}
