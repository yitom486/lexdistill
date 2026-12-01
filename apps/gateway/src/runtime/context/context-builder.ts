import type { ContextSnapshot, ContextFocusItem } from '@lexdistill/agent-runtime';
import { summarizeLearningEvidence } from '@lexdistill/learning';
import { COURSE_STAGES, type LearnerProfileSnapshot, type LearnerRepository } from '@lexdistill/learner-core';
import type { GeneratedQuestion, Flashcard } from '@lexdistill/protocol';
import {
  isOk,
  type Result,
  type BusinessError,
  normalizeTrackLanguage,
  type TrackLanguage,
} from '@lexdistill/shared';
import { buildTrackCoachMetadata, skillMatchesTrack } from '../coach-language-policy.js';

export interface BuildTurnContextParams {
  profile: LearnerProfileSnapshot;
  currentQuestion?: GeneratedQuestion;
  userAnswer?: string;
  selectedWord?: string;
  focus?: ContextFocusItem;
  ui?: { activeTab?: string; activeMode?: string };
}

function countDueCards(cards: Flashcard[], nowIso: string): number {
  return cards.filter((c) => !c.fsrs.dueAt || c.fsrs.dueAt <= nowIso).length;
}

/** 从错题与薄弱项压缩近期错因标签（限长） */
export function deriveRecentErrorTags(
  mistakes: Array<{
    question?: { testedSkillId?: string | undefined; category?: string | undefined } | undefined;
  }>,
  weaknesses: Array<{ skillId: string }>
): string[] {
  const tags: string[] = [];
  const push = (raw: string | undefined) => {
    if (!raw) return;
    const segment = raw.includes('.') ? raw.split('.')[1]! : raw;
    const tag = segment.replace(/_/g, ' ').trim().toUpperCase();
    if (tag && !tags.includes(tag)) tags.push(tag);
  };

  for (const m of mistakes.slice(0, 12)) {
    push(m.question?.testedSkillId);
    const cat = m.question?.category;
    if (cat && !tags.includes(cat)) tags.push(cat);
  }
  for (const w of weaknesses.slice(0, 5)) {
    push(w.skillId);
  }
  return tags.slice(0, 8);
}

function resolveTrack(
  client?: Partial<ContextSnapshot>,
  profileLang?: string | null
): TrackLanguage {
  return normalizeTrackLanguage(client?.targetLanguage || profileLang);
}

/**
 * P3-3 快照文本上限（防每 turn prompt 膨胀；超长截断，turn 继续）。
 */
export const FOCUS_SURFACE_MAX = 500;
export const SELECTED_WORD_MAX = 200;

/**
 * focus 可见性校验所需的最小仓储面（结构化类型；完整门面天然满足，
 * mock／窄仓储缺方法时调用方回退为透传，见 sanitizeSnapshotReading）。
 */
export interface FocusValidationDeps {
  getDocumentById(
    documentId: string
  ): Promise<Result<{ userId: string; sourceKind: string } | null, BusinessError>>;
  listContentSegments(
    documentId: string
  ): Promise<Result<Array<{ id: string }>, BusinessError>>;
}

function hasFocusValidation(
  repo: unknown
): repo is FocusValidationDeps {
  if (!repo || typeof repo !== 'object') return false;
  const r = repo as Record<string, unknown>;
  return (
    typeof r.getDocumentById === 'function' && typeof r.listContentSegments === 'function'
  );
}

function isDocumentVisibleToUser(
  doc: { userId: string; sourceKind: string } | null,
  userId: string
): boolean {
  return !!doc && (doc.userId === userId || doc.sourceKind === 'curriculum_textbook');
}

/**
 * P3-3 快照阅读消毒（turn-handlers 在 buildTurnSnapshot 之后调用）：
 * - selectedWord／focus.surface 超长截断；
 * - 无 documentId／segmentId 的 focus 原样透传（非阅读类型不受影响）；
 * - 有归属的 focus 必经可见性校验：文档不存在／不可见、segment 缺失或
 *   归属不符、segmentId 无 documentId，一律丢弃整个 focus，turn 继续；
 * - 仓储面缺失（mock／窄仓储）时回退透传，不阻断 turn。
 */
export async function sanitizeSnapshotReading(
  repo: unknown,
  userId: string,
  snapshot: ContextSnapshot
): Promise<ContextSnapshot> {
  let { focus } = snapshot;
  const selectedWord =
    typeof snapshot.selectedWord === 'string' && snapshot.selectedWord.length > SELECTED_WORD_MAX
      ? snapshot.selectedWord.slice(0, SELECTED_WORD_MAX)
      : snapshot.selectedWord;
  if (focus && focus.surface.length > FOCUS_SURFACE_MAX) {
    focus = { ...focus, surface: focus.surface.slice(0, FOCUS_SURFACE_MAX) };
  }
  if (!focus) {
    return selectedWord === snapshot.selectedWord ? snapshot : { ...snapshot, selectedWord };
  }
  const documentId = focus.documentId?.trim() || undefined;
  const segmentId = focus.segmentId?.trim() || undefined;
  if (!documentId && !segmentId) return focus === snapshot.focus && selectedWord === snapshot.selectedWord
    ? snapshot
    : { ...snapshot, focus, selectedWord };
  if (!hasFocusValidation(repo)) return { ...snapshot, focus, selectedWord };
  if (segmentId && !documentId) return { ...snapshot, focus: undefined, selectedWord };
  const docRes = await (repo as FocusValidationDeps).getDocumentById(documentId as string);
  const doc = isOk(docRes) ? docRes.value : null;
  if (!isDocumentVisibleToUser(doc, userId)) {
    return { ...snapshot, focus: undefined, selectedWord };
  }
  if (segmentId) {
    const segsRes = await (repo as FocusValidationDeps).listContentSegments(documentId as string);
    const hit = isOk(segsRes) ? segsRes.value.some((s) => s.id === segmentId) : false;
    if (!hit) return { ...snapshot, focus: undefined, selectedWord };
  }
  return {
    ...snapshot,
    focus: { ...focus, ...(documentId ? { documentId } : {}), ...(segmentId ? { segmentId } : {}) },
    selectedWord,
  };
}

export class ContextBuilder {
  /**
   * 组装每轮对话的不可变 Context Snapshot (支持经典入参)
   */
  public build(params: BuildTurnContextParams): ContextSnapshot {
    const { profile, currentQuestion, userAnswer, selectedWord, focus, ui } = params;
    const track = normalizeTrackLanguage(profile.targetLanguage);

    // 暂停上送学习者画像：多视角用户画像定型前不上送 learnerLevel / topWeaknesses / learnerDigest
    return {
      targetLanguage: track,
      learnerLevel: 'UNKNOWN',
      locale: 'zh-CN',
      ui: ui || { activeTab: 'TUTOR' },
      focus: focus || (currentQuestion ? {
        kind: 'QUESTION' as const,
        id: currentQuestion.id,
        surface: currentQuestion.content,
        correctAnswer: currentQuestion.correctAnswer,
        userAnswer,
        explanation: currentQuestion.explanation,
        skillTag: currentQuestion.testedSkillId,
      } : undefined),
      topWeaknesses: [],
      currentQuestion: currentQuestion
        ? {
            id: currentQuestion.id,
            content: currentQuestion.content,
            correctAnswer: currentQuestion.correctAnswer,
            userAnswer,
          }
        : undefined,
      selectedWord,
      metadata: buildTrackCoachMetadata(track),
    };
  }

  /**
   * 从客户端快照实时聚合轻量 ContextSnapshot（保持轨道与焦点真实，暂停上送学习者画像摘要）
   */
  public async buildTurnSnapshot(
    userId: string,
    learnerRepo: LearnerRepository,
    clientSnapshot?: Partial<ContextSnapshot>
  ): Promise<ContextSnapshot> {
    const profileRes = await learnerRepo.getLearnerProfile(userId);
    const activeProfile = isOk(profileRes) ? profileRes.value : null;
    const track = resolveTrack(clientSnapshot, activeProfile?.targetLanguage);
    const coachMeta = buildTrackCoachMetadata(track);

    return {
      targetLanguage: track,
      learnerLevel: 'UNKNOWN',
      locale: clientSnapshot?.locale || 'zh-CN',
      ui: clientSnapshot?.ui || { activeTab: 'TUTOR' },
      focus: clientSnapshot?.focus,
      userIntentHint: clientSnapshot?.userIntentHint || 'EXPLAIN',
      constraints: clientSnapshot?.constraints,
      topWeaknesses: [],
      metadata: {
        ...(clientSnapshot?.metadata || {}),
        ...coachMeta,
      },
      currentQuestion: clientSnapshot?.currentQuestion,
      selectedWord: clientSnapshot?.selectedWord,
    };
  }
}
