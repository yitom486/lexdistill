import { useState } from 'react';
import { MaxExcerptCharacters, MaxGenerationBatch, ReadingExcerptSchema } from '@lexdistill/protocol';

type Range = { start: number; end: number; text: string };

export function useExcerptSelection(invalidate: () => void, disabled: boolean) {
  const [candidate, setCandidate] = useState<Range | null>(null);
  const [items, setItems] = useState<Range[]>([]);
  const select = (field: HTMLTextAreaElement) => {
    const { selectionStart: start, selectionEnd: end, value } = field;
    setCandidate(start < end ? { start, end, text: value.slice(start, end).trim() } : null);
  };
  const size = items.reduce((sum, x) => sum + x.text.length, 0);
  const validate = (range: Range) => {
    if (items.length >= MaxGenerationBatch) return '选段已满，请先移除一段。';
    if (!ReadingExcerptSchema.safeParse(range.text).success) return '请选取至少 10 个字符的有效原文。';
    if (size + range.text.length > MaxExcerptCharacters) return '选段总长度超限，请缩短选段。';
    if (items.some(x => x.text === range.text || (x.start < range.end && range.start < x.end))) {
      return '请选取与已加入内容不同且不重叠的段落。';
    }
    return null;
  };
  const error = candidate && validate(candidate);
  const add = () => {
    if (disabled || !candidate || error) return;
    invalidate();
    setItems([...items, candidate]);
  };
  const remove = (index: number) => {
    if (disabled) return;
    invalidate();
    setItems(items.filter((_, i) => i !== index));
  };
  const reset = () => { setCandidate(null); setItems([]); };
  return { items, size, select, candidate, error, add, remove, reset };
}
