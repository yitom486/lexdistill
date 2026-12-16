import { useState } from 'react';
import { SubjectiveWritingWorkbench } from './SubjectiveWritingWorkbench.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select.js';

/** 体裁值（传网关的参数）→ 用户可读名称。值与参数不变，只换显示。 */
export const WRITING_GENRE_LABELS: Record<string, string> = {
  translation: '翻译',
  email: '邮件',
  essay: '短议论文',
  diary: '日记',
  news_response: '读后续写',
};

export function WritingStudioWorkbench() {
  const [genre, setGenre] = useState('translation');
  const [difficulty, setDifficulty] = useState('3');
  return (
    <section className="w-full space-y-5">
      <h1 className="text-2xl font-bold tracking-tight text-ink">写作与翻译工作室</h1>
      <SubjectiveWritingWorkbench
        genre={genre}
        difficulty={Number(difficulty)}
        controls={busy => <>
          <Select disabled={busy} value={genre} onValueChange={(v) => v && setGenre(v)}>
            <SelectTrigger className="w-[8.5rem]" aria-label="体裁">
              <SelectValue>{WRITING_GENRE_LABELS[genre] ?? genre}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {Object.entries(WRITING_GENRE_LABELS).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select disabled={busy} value={difficulty} onValueChange={(v) => v && setDifficulty(v)}>
            <SelectTrigger className="w-[7rem]" aria-label="难度">
              <SelectValue>{`难度 Lv.${difficulty}`}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {[1, 2, 3, 4, 5].map((d) => (
                <SelectItem key={d} value={String(d)}>
                  难度 {d}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>}
      />
    </section>
  );
}
