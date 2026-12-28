import {
  normalizeTrackLanguage,
  ok,
  err,
  type Result,
  BusinessError,
  translateToBusinessError,
} from '@lexdistill/shared';
import type { Database } from 'bun:sqlite';

/**
 * D3 起家在 storage-sqlite（前身 gateway modules/dictionary/persistence/wordlists.ts，
 * 逻辑不变）。参数收窄为 `{ sqlite }`（本文件只用原生连接，不用 drizzle/repo 回指）。
 */

export interface WordlistWord {
  entryId: string;
  headword: string;
  reading?: string | undefined;
  meanings: string[];
  partOfSpeech?: string | undefined;
  sourceLabel: string;
  collected: boolean;
  studied: boolean;
  /** 词库隐含等级（n5_ 前缀 → N5；starter 等入门包无等级，不参与门判定）。 */
  jlpt?: string | undefined;
}

/**
 * 词库组→隐含 JLPT（唯一映射点；调用方不得各自猜）。
 * 约定：组 id 含 `-n{1-5}-` 片段即取该级（如 ja-n5-core → N5）；
 * 无此片段（starter 入门包等）返回 null，表示不限级、恒放行
 * （与“未知技能只走难度闸，不断新内容活路”同哲学）。
 */
export function bankJlptLevel(groupId: string): string | null {
  const matched = /-n([1-5])-/i.exec(groupId);
  return matched ? `N${matched[1]}` : null;
}

export interface WordlistGroup {
  id: string;
  title: string;
  subtitle: string;
  words: WordlistWord[];
}

// The desktop bundles these same ordered groups and the parameterized read at build time.
export const WORDLIST_GROUPS = [
  { language: 'ja', prefix: 'starter_ja_', id: 'ja-kana-starter', title: '假名入门 24 词',
    subtitle: '纯假名：五十音学完后来这里认第一批词' },
  { language: 'ja', prefix: 'n5_ja_', id: 'ja-n5-core', title: 'N5 核心 100 词',
    subtitle: '汉字表记+标准读音：零基础第一批“能读会认”的词' },
  { language: 'ko', prefix: 'starter_ko_', id: 'ko-starter', title: '韩语入门 24 词',
    subtitle: '开箱即学：点词展开学透，收进生词本' },
  { language: 'en', prefix: 'starter_en_', id: 'en-starter', title: '英语入门 24 词',
    subtitle: '开箱即学：点词展开学透，收进生词本' },
] as const;

// GLOB treats underscores literally. Match a card by source or by the owner's exact
// vocabulary spelling and reading. Multiple links count once and any study mark wins.
export const WORDLIST_SQL = `
  WITH cards AS (
    SELECT id, source_entry_id, vocabulary_id, studied_at FROM flashcards
    WHERE user_id=?1 AND language=?2 AND type='VOCABULARY'
  ), links AS (
    SELECT source_entry_id AS entry_id, id, studied_at FROM cards WHERE source_entry_id GLOB ?3
    UNION ALL
    SELECT e.id, f.id, f.studied_at FROM cards f
    JOIN global_vocabulary g ON g.id=f.vocabulary_id AND g.user_id=?1 AND g.language=?2
    JOIN local_dictionary_entries e ON e.language=?2 AND e.id GLOB ?3
      AND g.word=e.headword AND g.reading=coalesce(e.reading,e.romanization,'')
  ), states AS (
    SELECT entry_id, COALESCE(MIN(id) FILTER (WHERE studied_at IS NOT NULL), MIN(id)) AS card_id,
           MAX(studied_at IS NOT NULL) AS studied
    FROM links GROUP BY entry_id
  )
  SELECT e.id, e.headword, NULLIF(e.reading,'') AS reading, e.meanings_json,
         NULLIF(e.part_of_speech,'') AS part_of_speech, e.source_label, s.card_id, s.studied
  FROM local_dictionary_entries e LEFT JOIN states s ON s.entry_id=e.id
  WHERE e.language=?2 AND e.id GLOB ?3 ORDER BY e.rowid`;

interface WordRow {
  id: string;
  headword: string;
  reading: string | null;
  meanings_json: string;
  part_of_speech: string | null;
  source_label: string;
  card_id: string | null;
  studied: number | null;
}

function toWord(row: WordRow, jlpt: string | null): WordlistWord {
  let meanings: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.meanings_json);
    if (Array.isArray(parsed)) meanings = parsed.map(String);
  } catch {
    // Older dictionary entries may lack usable definitions.
  }
  return {
    entryId: row.id,
    headword: row.headword,
    ...(row.reading ? { reading: row.reading } : {}),
    meanings,
    ...(row.part_of_speech ? { partOfSpeech: row.part_of_speech } : {}),
    sourceLabel: row.source_label,
    collected: row.card_id !== null,
    studied: row.studied === 1,
    ...(jlpt ? { jlpt } : {}),
  };
}

export async function listWordlists(
  deps: { sqlite: Database },
  userId: string,
  language: string
): Promise<Result<WordlistGroup[], BusinessError>> {
  try {
    const track = normalizeTrackLanguage(language);
    const query = deps.sqlite.query<WordRow, [string, string, string]>(WORDLIST_SQL);
    const groups = WORDLIST_GROUPS.filter(group => group.language === track);
    return ok(deps.sqlite.transaction(() => groups.map(({ prefix, id, title, subtitle }) => {
      const jlpt = bankJlptLevel(id);
      const words = query.all(userId, track, prefix + '*').map(row => toWord(row, jlpt));
      return { id, title, subtitle, words };
    }))());
  } catch (error) {
    return err(
      translateToBusinessError(error, {
        category: 'DATABASE',
        action: 'listWordlists',
        entityId: userId,
      })
    );
  }
}
