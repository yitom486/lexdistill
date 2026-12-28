import type { PracticePlanRun } from '@lexdistill/protocol';
import { BLOCK_KIND_LABELS } from './practice-plan-editor-options.js';

interface Props {
  run: PracticePlanRun;
  items: { blockId: string }[];
  skipped?: { blockId: string; reason?: string | undefined }[] | undefined;
}

function hint(reason: string | undefined) {
  switch (reason) {
    case 'NEED_STUDY': return '先在生词闪卡学完新词';
    case 'NEED_LESSON': return '先完成相关讲义';
    case 'LEVEL_GATE': return '暂无适合当前等级的题目';
    default: return '可用题目不足';
  }
}

// Derive counts from the frozen items so the notice also survives a restart.
export function AssemblyShortages({ run, items, skipped }: Props) {
  const missing = run.blocks.flatMap(block => {
    const count = items.filter(i => i.blockId === block.id).length;
    if (count >= block.count) return [];
    const reason = skipped?.find(b => b.blockId === block.id)?.reason;
    return [<li key={block.id}>{block.title || BLOCK_KIND_LABELS[block.kind]} · 已组 {count}/{block.count} 题，{hint(reason)}</li>];
  });
  return missing.length ? <ul role="status" className="space-y-1 text-sm text-ink-faint-soft">{missing}</ul> : null;
}
